import { describe, expect, it } from "vitest";
import { formatDuration } from "./format";

describe("formatDuration", () => {
  it.each([
    [210, "0.21s"],
    [4800, "4.8s"],
    [12_300, "12s"],
    [65_000, "1m 05s"],
    [600_000, "10m 00s"],
  ])("%i ms → %s", (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });
});
