import { describe, expect, it } from "vitest";
import { editDiff } from "./diff";

describe("editDiff", () => {
  it("shows only the changed lines with a little context", () => {
    const old = "a\nb\nc\nd\ne\nf";
    expect(editDiff({ path: "x", old, new: old.replace("d", "D") })).toEqual([
      { kind: "ctx", text: "b" },
      { kind: "ctx", text: "c" },
      { kind: "del", text: "d" },
      { kind: "add", text: "D" },
      { kind: "ctx", text: "e" },
      { kind: "ctx", text: "f" },
    ]);
  });

  it("shows a new file as added lines", () => {
    expect(editDiff({ path: "x", old: "", new: "one\ntwo" })).toEqual([
      { kind: "add", text: "one" },
      { kind: "add", text: "two" },
    ]);
  });

  it("handles pure insertions", () => {
    expect(editDiff({ path: "x", old: "a\nc", new: "a\nb\nc" })).toEqual([
      { kind: "ctx", text: "a" },
      { kind: "add", text: "b" },
      { kind: "ctx", text: "c" },
    ]);
  });
});
