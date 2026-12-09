import { describe, expect, it } from "vitest";
import { historySuggestion } from "./suggest";

describe("historySuggestion", () => {
  const history = ["git status", "git stash pop", "npm test", "git stash"];

  it("completes from the newest matching command", () => {
    expect(historySuggestion("git st", history)).toBe("ash");
    expect(historySuggestion("git stat", history)).toBe("us");
    expect(historySuggestion("git stash ", history)).toBe("pop");
  });

  it("suggests nothing for blank input, exact matches or no match", () => {
    expect(historySuggestion("", history)).toBe("");
    expect(historySuggestion("  ", history)).toBe("");
    expect(historySuggestion("npm test", history)).toBe("");
    expect(historySuggestion("cargo", history)).toBe("");
  });
});
