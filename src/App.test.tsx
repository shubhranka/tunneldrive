import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import App from "./App";
import { applyPtyEvents } from "./state/blocks";
import { useTerminal } from "./state/terminal";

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

  it("opens AI settings from the sidebar", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /AI model/ }));
    const dialog = screen.getByRole("dialog", { name: "AI settings" });
    expect(within(dialog).getByLabelText("Model for answers")).toHaveValue("claude-opus-5-5");
    fireEvent.click(within(dialog).getByRole("button", { name: "Ollama" }));
    expect(within(dialog).getByLabelText("Server URL")).toHaveValue("http://localhost:11434");
    expect(within(dialog).queryByLabelText("API key")).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /AI model/ })).toHaveTextContent("Ollama");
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
});
