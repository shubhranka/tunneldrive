import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown, shellCommand } from "./markdown";

describe("parseMarkdown", () => {
  it("splits prose from fenced code", () => {
    expect(parseMarkdown("Find it:\n\n```sh\nlsof -i :3000\n```\n\nThen kill it.")).toEqual([
      { type: "text", text: "Find it:" },
      { type: "code", lang: "sh", code: "lsof -i :3000", closed: true },
      { type: "text", text: "Then kill it." },
    ]);
  });

  it("marks a fence that is still streaming as open", () => {
    expect(parseMarkdown("Run:\n```bash\nnpm i")).toEqual([
      { type: "text", text: "Run:" },
      { type: "code", lang: "bash", code: "npm i", closed: false },
    ]);
  });
});

describe("parseInline", () => {
  it("finds inline code and bold", () => {
    expect(parseInline("Use `kill` with the **PID**.")).toEqual([
      { type: "text", text: "Use " },
      { type: "code", text: "kill" },
      { type: "text", text: " with the " },
      { type: "bold", text: "PID" },
      { type: "text", text: "." },
    ]);
  });
});

describe("shellCommand", () => {
  it("accepts shell languages and strips prompts", () => {
    expect(shellCommand("sh", "git status\n")).toBe("git status");
    expect(shellCommand("console", "$ npm test\n$ npm run build")).toBe("npm test\nnpm run build");
    expect(shellCommand("", "ls")).toBe("ls");
  });

  it("rejects other languages", () => {
    expect(shellCommand("ts", "const x = 1;")).toBeNull();
    expect(shellCommand("sh", "  \n")).toBeNull();
  });
});
