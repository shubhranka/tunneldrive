import { describe, expect, it } from "vitest";
import type { Block } from "../types";
import { commandResult, editResult, stepMessage, taskMessage } from "./agent";

describe("agent messages", () => {
  it("puts the terminal context before the task", () => {
    expect(taskMessage("Working directory: ~/api", "fix the tests").content).toBe(
      "<terminal_context>\nWorking directory: ~/api\n</terminal_context>\n\nTask: fix the tests",
    );
    expect(taskMessage(" ", "list files").content).toBe("Task: list files");
    expect(taskMessage("", "free port 3000", "Run lsof -i :3000").content).toBe(
      "<earlier_answer>\nRun lsof -i :3000\n</earlier_answer>\n\nTask: free port 3000",
    );
  });

  it("replays the model's step as flat JSON", () => {
    const message = stepMessage({ thought: "Look", action: { type: "run", command: "ls" } });
    expect(message.role).toBe("assistant");
    expect(JSON.parse(message.content)).toEqual({ thought: "Look", action: "run", command: "ls" });
  });

  it("reports a command's exit code and plain output", () => {
    const block: Block = {
      kind: "command",
      id: "b",
      cwd: "~/api",
      command: "npm test",
      output: "\x1b[31mFAIL\x1b[0m one\r\n",
      exitCode: 1,
    };
    expect(commandResult(block, "~/api").content).toBe(
      "Ran: npm test\nExit code: 1\nCurrent directory: ~/api\n<output>\nFAIL one\n</output>",
    );
    expect(commandResult({ ...block, output: "" }).content).toContain("(no output)");
  });

  it("reports edits", () => {
    expect(editResult(["a.ts", "b.ts"]).content).toBe("Applied the edits to a.ts, b.ts.");
    expect(editResult([], "no match")).toHaveProperty(
      "content",
      expect.stringContaining("no match"),
    );
  });
});
