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

  it("overwrites in place, like a terminal, unless the line is erased", () => {
    expect(plainOutput("loading\rdone")).toBe("doneing");
    expect(plainOutput("loading\r\x1b[Kdone")).toBe("done");
  });

  it("keeps colours per character", () => {
    expect(normalizeOutput("\x1b[32mok\x1b[0m!")).toBe("\x1b[0m\x1b[32mok\x1b[0m!");
  });

  it("redraws earlier lines moved to with cursor-up (docker pull)", () => {
    const raw =
      "Pulling from ros\r\n" +
      "\r\n\x1b[1A\x1b[2K\ra1: Downloading 10%\r\x1b[1B" +
      "\r\n\x1b[1A\x1b[2K\rb2: Downloading 5%\r\x1b[1B" +
      "\x1b[2A\x1b[2K\ra1: Download complete\r\x1b[2B";
    expect(plainOutput(raw)).toBe("Pulling from ros\na1: Download complete\nb2: Downloading 5%");
  });

  it("drops cursor visibility and other private modes", () => {
    expect(plainOutput("\x1b[?25lhi\x1b[?25h")).toBe("hi");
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
