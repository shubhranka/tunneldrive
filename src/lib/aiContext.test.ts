import { describe, expect, it } from "vitest";
import type { Block, Tab } from "../types";
import { buildContext, suggestContext } from "./aiContext";

const block = (id: string, command: string, output: string, exitCode: number | null): Block => ({
  kind: "command",
  id,
  cwd: "~/api",
  command,
  output,
  exitCode,
});

const tab: Tab = {
  id: "t",
  title: "",
  status: "ready",
  altScreen: false,
  context: { cwd: "~/api", git: { branch: "main", dirty: 2 }, runtime: "node 22.11" },
  blocks: [
    block("1", "ls", "a\nb", 0),
    block("2", "git pull", "Already up to date.", 0),
    block("3", "npm test", "\x1b[31mFAIL\x1b[0m token.test.ts", 1),
    { kind: "ai", id: "a", question: "?", answer: "", status: "done" },
  ],
};

describe("buildContext", () => {
  it("describes where the user is and the recent commands", () => {
    const { context, label } = buildContext(tab);
    expect(context).toContain("Working directory: ~/api");
    expect(context).toContain("Git branch: main (2 changed files)");
    expect(context).toContain("Runtime: node 22.11");
    expect(context).toContain("$ npm test\n(exit code 1, in ~/api)\nFAIL token.test.ts");
    expect(label).toBeUndefined();
  });

  it("puts the attached command last and labels it", () => {
    const { context, label } = buildContext(tab, "1");
    expect(label).toBe("ls");
    const about = context.indexOf("The question is about this command:");
    expect(about).toBeGreaterThan(context.indexOf("$ npm test"));
    expect(context.slice(about)).toContain("$ ls");
    expect(context.match(/\$ ls/g)).toHaveLength(1);
  });

  it("keeps the end of long output", () => {
    const long = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join("\n");
    const { context } = buildContext({ ...tab, blocks: [block("x", "seq", long, 0)] }, "x");
    expect(context).toContain("[…earlier output trimmed]");
    expect(context).toContain("line 1999");
    expect(context).not.toContain("line 0\n");
  });
});

describe("suggestContext", () => {
  it("lists recent distinct commands without output", () => {
    const context = suggestContext(tab, ["ls", "npm test", "ls", "git pull"]);
    expect(context).toBe(
      [
        "Working directory: ~/api",
        "Git branch: main (2 changed files)",
        "Runtime: node 22.11",
        "",
        "Recent commands, oldest first:",
        "npm test",
        "ls",
        "git pull",
      ].join("\n"),
    );
  });
});
