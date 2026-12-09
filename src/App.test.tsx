import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import App from "./App";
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
});
