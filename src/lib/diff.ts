// Shows a fix's find-and-replace edits as diff lines.
import type { DiffLine, FileEdit } from "../types";

/** Unchanged lines kept around a change. */
const CONTEXT = 2;

const lines = (text: string) => (text === "" ? [] : text.replace(/\r\n/g, "\n").split("\n"));

export function editDiff(edit: FileEdit): DiffLine[] {
  const before = lines(edit.old);
  const after = lines(edit.new);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;

  const ctx = (text: string): DiffLine => ({ kind: "ctx", text });
  return [
    ...before.slice(Math.max(0, start - CONTEXT), start).map(ctx),
    ...before.slice(start, before.length - end).map((text): DiffLine => ({ kind: "del", text })),
    ...after.slice(start, after.length - end).map((text): DiffLine => ({ kind: "add", text })),
    ...before.slice(before.length - end, before.length - end + CONTEXT).map(ctx),
  ];
}
