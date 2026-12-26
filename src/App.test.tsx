import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { applyPtyEvents } from "./state/blocks";
import { useTerminal } from "./state/terminal";
import { scheduleAutoFix } from "./terminal/fix";
import { agentPrompted, agentSource } from "./terminal/agent";
import { continueWorkflow } from "./terminal/workflows";
import type { Block } from "./types";

const initial = useTerminal.getState();

describe("App (design mock)", () => {
  beforeEach(() => useTerminal.setState(initial, true));

  it("renders the mock blocks with exit pill and duration", () => {
    render(<App />);
    expect(
      screen.getByRole("region", { name: "Command block: git pull --rebase" }),
    ).toBeInTheDocument();
    const failed = screen.getByRole("region", { name: "Command block: npm test -- auth, failed" });
    expect(failed).toHaveTextContent("exit 1");
    expect(failed).toHaveTextContent("4.8s");
    expect(screen.getByText("FAIL")).toHaveAttribute("style", "color: var(--ansi-1);");
  });

  it("toggles input mode", () => {
    render(<App />);
    const ask = screen.getByRole("button", { name: "Ask AI" });
    expect(ask).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(ask);
    expect(ask).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Command" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("accepts the ghost suggestion with Tab", () => {
    render(<App />);
    const input = screen.getByLabelText("Command or question");
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue('git commit -am "fix(auth): parse TOKEN_TTL as number"');
  });

  it("dismisses the suggested fix", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Suggested fix")).not.toBeInTheDocument();
  });

  it("offers Stop while a command runs", () => {
    const running: Block = {
      kind: "command",
      id: "b3",
      cwd: "~/acme/api",
      command: "npm run dev",
      output: "",
      exitCode: null,
      startedAt: Date.now(),
    };
    useTerminal.getState().updateTab("t1", (t) => ({
      ...t,
      status: "running",
      blocks: [...t.blocks, running],
    }));
    render(<App />);
    const block = screen.getByRole("region", { name: "Command block: npm run dev" });
    expect(within(block).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    const done = screen.getByRole("region", { name: "Command block: git pull --rebase" });
    expect(within(done).queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();

    act(() =>
      useTerminal.getState().updateTab("t1", (t) => ({
        ...t,
        status: "ready",
        blocks: t.blocks.map((b) => (b.id === "b3" ? { ...running, exitCode: 130 } : b)),
      })),
    );
    expect(within(block).queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
  });

  it("offers a restart when an update is downloaded, and asks first if a command runs", () => {
    render(<App />);
    expect(screen.queryByRole("button", { name: /Restart/ })).not.toBeInTheDocument();
    act(() => {
      useTerminal.setState({ update: "9.9.9" });
      useTerminal.getState().updateTab("t1", (t) => ({ ...t, status: "running" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Restart to update to 9.9.9" }));
    expect(
      screen.getByRole("button", { name: "This ends running commands. Restart?" }),
    ).toBeInTheDocument();
  });

  it("switches and adds tabs", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("tab", { name: "scratch" }));
    expect(screen.getByRole("tab", { name: "scratch" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(screen.getAllByRole("tab")).toHaveLength(4);
  });

  it("runs on Enter, adds a line on Shift+Enter, and browses history", () => {
    render(<App />);
    const input = screen.getByLabelText("Command or question") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "echo a" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(input).toHaveValue("echo a");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input).toHaveValue("echo a");
  });

  it("leaves the arrows to the editor inside a multi-line command", () => {
    useTerminal.setState({ history: ["old"] });
    render(<App />);
    const input = screen.getByLabelText("Command or question") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "for x in 1 2\ndo echo $x; done" } });
    input.setSelectionRange(input.value.length, input.value.length);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toContain("for x in");
    input.setSelectionRange(0, 0);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input).toHaveValue("old");
  });

  it("asks the AI and streams the answer with runnable commands", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Ask AI" }));
    const input = screen.getByLabelText("Command or question");
    fireEvent.change(input, { target: { value: "Why is port 3000 busy?" } });
    fireEvent.keyDown(input, { key: "Enter" });

    const answer = screen.getByRole("region", { name: "AI answer: Why is port 3000 busy?" });
    expect(screen.getByRole("button", { name: "Command" })).toHaveAttribute("aria-pressed", "true");
    expect(await within(answer).findByText("lsof -i :3000")).toBeInTheDocument();
    expect(await within(answer).findByRole("button", { name: "Copy answer" })).toBeInTheDocument();

    fireEvent.click(within(answer).getAllByRole("button", { name: "Edit" })[0]);
    expect(input).toHaveValue("lsof -i :3000");
  });

  it("attaches the last command with ⌘I and explains it on Enter", () => {
    render(<App />);
    fireEvent.keyDown(window, { key: "i", metaKey: true });
    expect(screen.getByRole("button", { name: "Ask AI" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("About: npm test -- auth")).toBeInTheDocument();

    const input = screen.getByLabelText("Command or question");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const answer = screen.getByRole("region", { name: /^AI answer: What happened here/ });
    expect(answer).toHaveTextContent("about npm test -- auth");
    expect(screen.queryByText("About: npm test -- auth")).not.toBeInTheDocument();
  });

  it("stops a streaming answer", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Ask AI" }));
    const input = screen.getByLabelText("Command or question");
    fireEvent.change(input, { target: { value: "hi" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(screen.getByText("Stopped.")).toBeInTheDocument();
  });

  it("opens AI settings from the sidebar", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /AI model/ }));
    const dialog = screen.getByRole("dialog", { name: "AI settings" });
    expect(within(dialog).getByLabelText("Model for answers")).toHaveValue("claude-opus-5-5");
    fireEvent.click(within(dialog).getByRole("button", { name: "Ollama" }));
    expect(within(dialog).getByLabelText("Server URL")).toHaveValue("http://localhost:11434");
    expect(within(dialog).queryByLabelText("API key")).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /AI model/ })).toHaveTextContent("Ollama");
  });

  it("can keep the AI from being contacted without a click", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /AI model/ }));
    const dialog = screen.getByRole("dialog", { name: "AI settings" });
    const fix = within(dialog).getByLabelText("Suggest a fix when a command fails");
    expect(fix).toBeChecked();
    fireEvent.click(within(dialog).getByLabelText("Only send to the AI when I press a button"));
    expect(fix).toBeDisabled();
    expect(fix).not.toBeChecked();
    expect(within(dialog).getByLabelText("Complete commands with AI as I type")).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(useTerminal.getState().ai?.settings.manualOnly).toBe(true));
  });

  it("saves patterns of secrets to hide, one per line", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /AI model/ }));
    const dialog = screen.getByRole("dialog", { name: "AI settings" });
    expect(within(dialog).getByLabelText("Hide secrets from the AI")).toBeChecked();
    expect(within(dialog).getByLabelText("Also hide these exact values")).toHaveAttribute(
      "type",
      "password",
    );
    fireEvent.change(within(dialog).getByLabelText("Also hide text matching"), {
      target: { value: "corp-[0-9]{6}\n\n  pin=(\\d+)  \n" },
    });
    fireEvent.change(within(dialog).getByLabelText("Your commands that take a secret"), {
      target: { value: "mytool login -k {secret}\n" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(useTerminal.getState().ai?.settings.hidePatterns).toEqual([
        "corp-[0-9]{6}",
        "pin=(\\d+)",
      ]),
    );
    expect(useTerminal.getState().ai?.settings.hideCommands).toEqual(["mytool login -k {secret}"]);
  });

  it("hides the pattern fields when hiding secrets is off", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /AI model/ }));
    const dialog = screen.getByRole("dialog", { name: "AI settings" });
    fireEvent.click(within(dialog).getByLabelText("Hide secrets from the AI"));
    expect(within(dialog).queryByLabelText("Also hide text matching")).not.toBeInTheDocument();
  });

  it("shows when a suggested command ran and offers to run it again", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Ask AI" }));
    const input = screen.getByLabelText("Command or question");
    fireEvent.change(input, { target: { value: "port?" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const answer = screen.getByRole("region", { name: "AI answer: port?" });
    await within(answer).findByRole("button", { name: "Copy answer" });

    fireEvent.click(within(answer).getAllByRole("button", { name: "Run" })[0]);
    expect(within(answer).getByText("Starting…")).toBeInTheDocument();

    const shell = (events: Parameters<typeof applyPtyEvents>[1]) =>
      act(() =>
        useTerminal.getState().updateTab("t1", (t) => applyPtyEvents(t, events, 0, () => "c1").tab),
      );
    shell([{ type: "commandStart", command: "lsof -i :3000", cwd: null }]);
    expect(within(answer).getByRole("button", { name: "Running…" })).toBeInTheDocument();
    shell([{ type: "commandEnd", exitCode: 0 }]);
    expect(within(answer).getByRole("button", { name: "✓ Ran" })).toBeInTheDocument();
    expect(within(answer).getByRole("button", { name: "Run again" })).toBeInTheDocument();
    // The other suggestion hasn't run.
    expect(within(answer).getByRole("button", { name: "Run" })).toBeInTheDocument();
  });

  it("closes tabs and keeps at least one", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Close api-server" }));
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { name: "deploy-prod" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Close scratch" }));
    fireEvent.click(screen.getByRole("button", { name: "Close deploy-prod" }));
    expect(screen.getAllByRole("tab")).toHaveLength(1);
  });

  it("shows a typing indicator until the answer starts", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Ask AI" }));
    const input = screen.getByLabelText("Command or question");
    fireEvent.change(input, { target: { value: "hi" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("status", { name: "Thinking" })).toBeInTheDocument();
  });

  it("shows the fix as a diff, applies it and undoes it", async () => {
    render(<App />);
    const failed = screen.getByRole("region", { name: "Command block: npm test -- auth, failed" });
    expect(within(failed).getByText("src/auth/token.ts")).toBeInTheDocument();
    expect(
      within(failed).getByText("- const ttl = process.env.TOKEN_TTL ?? 900;"),
    ).toBeInTheDocument();
    expect(
      within(failed).getByText("+ const ttl = Number(process.env.TOKEN_TTL ?? 900);"),
    ).toBeInTheDocument();

    fireEvent.click(within(failed).getByRole("button", { name: "Apply fix and rerun" }));
    expect(await within(failed).findByText(/Applied to src\/auth\/token.ts/)).toBeInTheDocument();
    expect(useTerminal.getState().tabs[0].pendingCommand).toBe("npm test -- auth");
    expect(within(failed).getByRole("button", { name: "Run again" })).toBeInTheDocument();

    fireEvent.click(within(failed).getByRole("button", { name: "Undo" }));
    expect(
      await within(failed).findByRole("button", { name: "Apply fix and rerun" }),
    ).toBeInTheDocument();
  });

  it("explains a failure with an AI answer about the block", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Explain" }));
    expect(
      screen.getByRole("region", { name: "AI answer: Why did `npm test -- auth` fail?" }),
    ).toHaveTextContent("about npm test -- auth");
  });

  it("suggests the newest matching command from history", () => {
    useTerminal.setState({ history: ["git status", "git stash", "npm test"] });
    render(<App />);
    const input = screen.getByLabelText("Command or question");
    fireEvent.change(input, { target: { value: "git st" } });
    expect(useTerminal.getState().suggestion).toBe("ash");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(useTerminal.getState().suggestion).toBe("");
    fireEvent.change(input, { target: { value: "git sta" } });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue("git stash");
  });

  describe("completing with AI", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const type = (value: string) => {
      const input = screen.getByLabelText("Command or question");
      fireEvent.change(input, { target: { value: "" } }); // the mock starts with text typed
      fireEvent.change(input, { target: { value } });
      act(() => vi.advanceTimersByTime(400));
      return useTerminal.getState().suggestion;
    };

    it("asks the fast model after a pause when history has no match", () => {
      const ai = useTerminal.getState().ai!;
      render(<App />);
      expect(type("git commit -am ")).toBe("");
      useTerminal.setState({ ai: { ...ai, keys: { claude: "env" } } });
      expect(type("git commit -am ")).toBe('"fix(auth): parse TOKEN_TTL as number"');
      useTerminal.setState({
        ai: { ...ai, settings: { ...ai.settings, autosuggest: false }, keys: { claude: "env" } },
      });
      expect(type("git commit -am ")).toBe("");
      useTerminal.setState({
        ai: { ...ai, settings: { ...ai.settings, manualOnly: true }, keys: { claude: "env" } },
      });
      expect(type("git commit -am ")).toBe("");
    });

    it("drops an answer for text that has since changed", () => {
      useTerminal.setState({ ai: { ...useTerminal.getState().ai!, keys: { claude: "env" } } });
      render(<App />);
      type("git");
      fireEvent.change(screen.getByLabelText("Command or question"), {
        target: { value: "git commit -am " },
      });
      act(() => vi.advanceTimersByTime(100));
      // Changed without a keystroke (↑ through history), before the model was asked.
      act(() => useTerminal.getState().setInput("git commit -am x"));
      act(() => vi.advanceTimersByTime(400));
      expect(useTerminal.getState().suggestion).toBe("");
    });
  });

  describe("suggesting fixes", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("asks for a fix from the block's actions", () => {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      fireEvent.click(screen.getByRole("button", { name: "Suggest fix" }));
      expect(screen.getByRole("status")).toHaveTextContent("Looking for a fix…");
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.getByText("Suggested fix")).toBeInTheDocument();
    });

    it("suggests one automatically after a failure when a key is set", () => {
      const ai = useTerminal.getState().ai!;
      const auto = (keys: typeof ai.keys, autoFix = true, manualOnly = false) => {
        useTerminal.setState({
          ai: { ...ai, settings: { ...ai.settings, autoFix, manualOnly }, keys },
        });
        useTerminal.getState().dismissFix("b2");
        scheduleAutoFix("t1", "b2");
        act(() => vi.advanceTimersByTime(700));
        return useTerminal.getState().tabs[0].blocks.find((b) => b.id === "b2");
      };
      render(<App />);
      expect(auto({ claude: null })).not.toHaveProperty("fix.status");
      expect(auto({ claude: "env" }, false)).not.toHaveProperty("fix.status");
      expect(auto({ claude: "env" }, true, true)).not.toHaveProperty("fix.status");
      expect(auto({ claude: "env" })).toHaveProperty("fix.status", "loading");
    });
  });

  it("deletes one recent ask and clears them all after confirming", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Delete Why is port 3000 busy?" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Why is port 3000 busy?" }),
      ).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(screen.getByRole("button", { name: "Squash last 3 commits" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear all?" }));
    await waitFor(() =>
      expect(screen.getByText("Questions you ask the AI show up here")).toBeInTheDocument(),
    );
  });

  describe("tabs, workflows and the palette", () => {
    const tabNames = () => screen.getAllByRole("tab").map((t) => t.textContent);
    const lastHistory = () => useTerminal.getState().history.slice(-1)[0];
    const finish = (exitCode: number) =>
      useTerminal.getState().updateTab("t1", (t) => {
        const block: Block = {
          kind: "command",
          id: crypto.randomUUID(),
          cwd: "~",
          command: t.pendingCommand ?? "",
          output: "",
          exitCode,
        };
        return { ...t, blocks: [...t.blocks, block] };
      });

    it("renames a tab, and an empty name labels it after its directory", () => {
      render(<App />);
      const rename = (name: string) => {
        fireEvent.doubleClick(screen.getByRole("tab", { name: /api|backend/ }));
        const field = screen.getByRole("textbox", { name: "Tab name" });
        fireEvent.change(field, { target: { value: name } });
        fireEvent.keyDown(field, { key: "Enter" });
      };
      rename("backend");
      expect(tabNames()[0]).toBe("backend");
      rename("");
      expect(tabNames()[0]).toBe("api");
      fireEvent.doubleClick(screen.getByRole("tab", { name: "api" }));
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Tab name" }), { key: "Escape" });
      expect(tabNames()[0]).toBe("api");
    });

    it("reorders tabs by dragging", () => {
      render(<App />);
      const tab = (name: string) => screen.getByRole("tab", { name }).parentElement!;
      fireEvent.dragStart(tab("scratch"));
      fireEvent.dragOver(tab("api-server"));
      fireEvent.drop(tab("api-server"));
      expect(tabNames()).toEqual(["scratch", "api-server", "deploy-prod"]);
    });

    it("asks for placeholder values, then runs the commands one after another", () => {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "Tail prod logs" }));
      const dialog = screen.getByRole("dialog", { name: "Run Tail prod logs" });
      const run = within(dialog).getByRole("button", { name: "Run" });
      expect(run).toBeDisabled();
      fireEvent.change(within(dialog).getByLabelText("service"), { target: { value: "api" } });
      expect(within(dialog).getByLabelText("Commands to run")).toHaveTextContent(
        "kubectl logs -f deploy/api --since=10m",
      );
      fireEvent.click(run);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(lastHistory()).toBe("kubectl config use-context prod");
      finish(0);
      continueWorkflow("t1");
      expect(lastHistory()).toBe("kubectl logs -f deploy/api --since=10m");
    });

    it("stops a workflow at the first failure", () => {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "Reset local database" }));
      expect(lastHistory()).toBe("dropdb --if-exists acme_dev");
      finish(1);
      continueWorkflow("t1");
      expect(lastHistory()).toBe("dropdb --if-exists acme_dev");
    });

    it("creates, edits and deletes a workflow", async () => {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "New workflow" }));
      let dialog = screen.getByRole("dialog", { name: "New workflow" });
      expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
      fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Deploy" } });
      fireEvent.change(within(dialog).getByLabelText("Commands"), {
        target: { value: "git pull\n\nnpm run deploy -- {{env}}\n" },
      });
      expect(dialog).toHaveTextContent("Asks for: env");
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(useTerminal.getState().workflows.find((w) => w.name === "Deploy")?.commands).toEqual([
        "git pull",
        "npm run deploy -- {{env}}",
      ]);

      fireEvent.click(screen.getByRole("button", { name: "Edit Deploy" }));
      dialog = screen.getByRole("dialog", { name: "Edit workflow" });
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete for good" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.queryByRole("button", { name: "Deploy" })).not.toBeInTheDocument();
    });

    it("saves selected blocks as a workflow", () => {
      render(<App />);
      const select = (name: string) =>
        fireEvent.click(
          within(screen.getByRole("region", { name })).getByRole("button", { name: "Select" }),
        );
      select("Command block: npm test -- auth, failed");
      select("Command block: git pull --rebase");
      const bar = screen.getByRole("toolbar", { name: "Selected commands" });
      expect(bar).toHaveTextContent("2 commands selected");
      fireEvent.click(within(bar).getByRole("button", { name: "Save as workflow" }));
      const dialog = screen.getByRole("dialog", { name: "New workflow" });
      expect(within(dialog).getByLabelText("Commands")).toHaveValue(
        "git pull --rebase\nnpm test -- auth",
      );
      expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    });

    it("opens the palette with the shortcut and switches tabs from it", () => {
      render(<App />);
      fireEvent.keyDown(window, { key: "K", code: "KeyK", ctrlKey: true, shiftKey: true });
      const search = screen.getByPlaceholderText("Search workflows, tabs, actions and history");
      fireEvent.change(search, { target: { value: "deploy-pr" } });
      fireEvent.keyDown(search, { key: "Enter" });
      expect(search).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("deploy-prod");
    });

    it("asks the AI from the palette", () => {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: /Command palette/ }));
      fireEvent.change(screen.getByPlaceholderText(/Search workflows/), {
        target: { value: "why is port 3000 busy" },
      });
      fireEvent.click(screen.getByRole("option", { name: "Ask AI: why is port 3000 busy" }));
      expect(screen.getByText("why is port 3000 busy")).toBeInTheDocument();
    });

    it("opens and switches tabs with shortcuts", () => {
      render(<App />);
      const key = (k: string, code: string) =>
        fireEvent.keyDown(window, { key: k, code, ctrlKey: true, shiftKey: true });
      key("T", "KeyT");
      expect(screen.getAllByRole("tab")).toHaveLength(4);
      key("@", "Digit2");
      expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("deploy-prod");
      key("(", "Digit9");
      expect(screen.getAllByRole("tab")[3]).toHaveAttribute("aria-selected", "true");
    });
  });

  describe("agent tasks", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const start = (task: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Ask AI" }));
      const input = screen.getByLabelText("Command or question");
      fireEvent.change(input, { target: { value: task } });
      fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
      act(() => vi.advanceTimersByTime(500));
    };
    const steps = () => useTerminal.getState().tabs[0].blocks.filter((b) => b.kind === "agent");
    /** The shell finishes the command the newest step ran. */
    const finishStep = (exitCode: number) => {
      const step = steps().slice(-1)[0];
      act(() => {
        useTerminal.getState().updateTab("t1", (t) => ({
          ...t,
          blocks: [
            ...t.blocks,
            {
              kind: "command",
              id: crypto.randomUUID(),
              cwd: "~/acme/api",
              command: "npm test -- auth",
              output: "Tests: 12 passed",
              exitCode,
              source: agentSource(step.id),
            },
          ],
        }));
        agentPrompted("t1");
      });
      act(() => vi.advanceTimersByTime(500));
    };

    it("proposes a step, runs it when approved, and continues until done", () => {
      render(<App />);
      start("make the auth tests pass");
      const task = screen.getByRole("region", { name: "Agent task: make the auth tests pass" });
      expect(task).toHaveTextContent("Run the failing test");
      fireEvent.click(within(task).getByRole("button", { name: "Run" }));
      expect(useTerminal.getState().history.slice(-1)[0]).toBe("npm test -- auth");
      expect(task).toHaveTextContent("Running below…");
      finishStep(0);
      expect(screen.getByText(/the task ends here/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Stop task" })).not.toBeInTheDocument();
      expect(useTerminal.getState().mode).toBe("cmd");
    });

    it("hands an answer over to the agent", () => {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "Ask AI" }));
      const input = screen.getByLabelText("Command or question");
      fireEvent.change(input, { target: { value: "free up port 3000" } });
      fireEvent.keyDown(input, { key: "Enter" });
      act(() => vi.advanceTimersByTime(5000));
      const answer = screen.getByRole("region", { name: "AI answer: free up port 3000" });
      fireEvent.click(within(answer).getByRole("button", { name: "Do it for me" }));
      act(() => vi.advanceTimersByTime(500));
      const task = screen.getByRole("region", { name: "Agent task: free up port 3000" });
      expect(within(task).getByRole("button", { name: "Run" })).toBeInTheDocument();
    });

    it("runs safe steps by itself with auto-run on", () => {
      render(<App />);
      start("check the tests");
      fireEvent.click(screen.getByRole("checkbox", { name: "Auto-run safe steps" }));
      expect(steps()[0]).toHaveProperty("status", "running");
    });

    it("skips a step and stops the task", () => {
      render(<App />);
      start("check the tests");
      fireEvent.click(screen.getByRole("button", { name: "Skip" }));
      expect(screen.getByText("Skipped")).toBeInTheDocument();
      expect(steps()).toHaveLength(2);
      fireEvent.click(screen.getByRole("button", { name: "Stop task" }));
      expect(steps().map((s) => s.status)).toEqual(["skipped", "stopped"]);
      act(() => vi.advanceTimersByTime(500));
      expect(steps()[1]).toHaveProperty("status", "stopped");
    });
  });
});
