// What the AI is told about the terminal, as src/lib/aiContext.ts does in the app.

import { plainOutput } from "./ansi.ts";
import type { ContextChips } from "./protocol.ts";

export type Block = {
  id: number;
  command: string;
  cwd: string;
  /** Raw output, capped. */
  output: string;
  exitCode: number | null;
  startedAt: number;
  /** Run by an agent task, which handles its own failures. */
  fromAgent?: boolean;
};

const RECENT_BLOCKS = 3;
const RECENT_CHARS = 3000;
const ATTACHED_CHARS = 12000;
const SUGGEST_COMMANDS = 15;

/** The end of a command's output, where errors usually are. */
export function outputTail(raw: string, max: number): string {
  const text = plainOutput(raw).trimEnd();
  if (text.length <= max) return text;
  const cut = text.slice(-max);
  const lineStart = cut.indexOf("\n");
  return "[…earlier output trimmed]\n" + (lineStart === -1 ? cut : cut.slice(lineStart + 1));
}

function describe(block: Block, max: number): string {
  const status = block.exitCode === null ? "still running" : `exit code ${block.exitCode}`;
  const output = outputTail(block.output, max);
  return [`$ ${block.command}`, `(${status}, in ${block.cwd})`, output || "(no output)"].join("\n");
}

function chipLines(chips: ContextChips | undefined): string[] {
  const lines: string[] = [];
  if (chips?.cwd) lines.push(`Working directory: ${chips.cwd}`);
  if (chips?.git) {
    const { branch, dirty } = chips.git;
    lines.push(`Git branch: ${branch}${dirty ? ` (${dirty} changed files)` : ""}`);
  }
  if (chips?.runtime) lines.push(`Runtime: ${chips.runtime}`);
  return lines;
}

/** Where the user is and the last few commands; `attached` is the one asked about. */
export function buildContext(
  chips: ContextChips | undefined,
  blocks: readonly Block[],
  attached?: Block,
): string {
  const lines = chipLines(chips);
  const recent = blocks.filter((b) => b !== attached).slice(-RECENT_BLOCKS);
  if (recent.length) {
    lines.push("", "Recent commands, oldest first:");
    recent.forEach((b) => lines.push("", describe(b, RECENT_CHARS)));
  }
  if (attached) {
    lines.push("", "The question is about this command:", "", describe(attached, ATTACHED_CHARS));
  }
  return lines.join("\n");
}

/** Lighter context for autosuggest: no output. */
export function suggestContext(
  chips: ContextChips | undefined,
  history: readonly string[],
): string {
  const lines = chipLines(chips);
  const recent = [...new Set(history.slice().reverse())].slice(0, SUGGEST_COMMANDS).reverse();
  if (recent.length) lines.push("", "Recent commands, oldest first:", ...recent);
  return lines.join("\n");
}

/** The rest of the newest history entry that starts with `input`. */
export function historySuggestion(input: string, history: readonly string[]): string {
  if (!input.trim()) return "";
  for (let i = history.length - 1; i >= 0; i--) {
    const command = history[i];
    if (command.length > input.length && command.startsWith(input)) {
      return command.slice(input.length);
    }
  }
  return "";
}
