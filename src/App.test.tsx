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
});
