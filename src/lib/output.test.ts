import { describe, expect, it } from "vitest";
import { appendCapped, normalizeOutput, plainOutput } from "./output";

describe("normalizeOutput", () => {
  it("converts CRLF and drops the trailing newline", () => {
    expect(normalizeOutput("a\r\nb\r\n")).toBe("a\nb");
  });

  it("keeps the last redraw of a carriage-return line", () => {
    expect(normalizeOutput("10%\r50%\r100%\r\ndone")).toBe("100%\ndone");
  });

  it("keeps the previous redraw while a new one is pending", () => {
    expect(normalizeOutput("10%\r50%\r")).toBe("50%");
  });

  it("carries colours across redraws", () => {
    expect(normalizeOutput("\x1b[32mloading\rdone")).toBe("\x1b[32mdone");
  });

  it("applies backspaces", () => {
    expect(normalizeOutput("helx\blo")).toBe("hello");
  });
});

describe("plainOutput", () => {
  it("strips escapes for copying", () => {
    expect(plainOutput("\x1b[31mFAIL\x1b[0m a\r\n")).toBe("FAIL a");
  });
});

describe("appendCapped", () => {
  it("appends under the limit", () => {
    expect(appendCapped("ab", "cd", 10)).toEqual({ output: "abcd", truncated: false });
  });

  it("drops whole leading lines over the limit", () => {
    expect(appendCapped("line1\nline2\n", "line3\n", 10)).toEqual({
      output: "line3\n",
      truncated: true,
    });
  });
});
