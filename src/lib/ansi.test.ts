import { describe, expect, it } from "vitest";
import { parseAnsi } from "./ansi";

describe("parseAnsi", () => {
  it("returns plain text as one unstyled segment", () => {
    expect(parseAnsi("hello")).toEqual([{ text: "hello", style: {} }]);
  });

  it("applies and resets basic colours", () => {
    expect(parseAnsi("\x1b[31mFAIL\x1b[0m  src/a.ts")).toEqual([
      { text: "FAIL", style: { fg: "var(--ansi-1)" } },
      { text: "  src/a.ts", style: {} },
    ]);
  });

  it("handles bright, bold and combined params", () => {
    const [seg] = parseAnsi("\x1b[1;92mok");
    expect(seg.style).toEqual({ bold: true, fg: "var(--ansi-10)" });
  });

  it("handles 256-colour and truecolor", () => {
    expect(parseAnsi("\x1b[38;5;196mx")[0].style.fg).toBe("rgb(255, 0, 0)");
    expect(parseAnsi("\x1b[38;5;244mx")[0].style.fg).toBe("rgb(128, 128, 128)");
    expect(parseAnsi("\x1b[48;2;1;2;3mx")[0].style.bg).toBe("rgb(1, 2, 3)");
  });

  it("treats an empty SGR as reset", () => {
    expect(parseAnsi("\x1b[32ma\x1b[mb")[1]).toEqual({ text: "b", style: {} });
  });

  it("drops non-SGR CSI and OSC sequences", () => {
    expect(parseAnsi("\x1b[2Ka\x1b]0;title\x07b\x1b]133;A\x1b\\c")).toEqual([
      { text: "abc", style: {} },
    ]);
  });
});
