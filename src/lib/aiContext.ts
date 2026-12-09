// Describes a tab's terminal state for the AI: where the user is and what the
// last few commands printed.
import type { Block, Tab } from "../types";
import { plainOutput } from "./output";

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

export type AiContext = { context: string; label?: string };

function chipLines(tab: Tab): string[] {
  const lines: string[] = [];
  const chips = tab.context;
  if (chips?.cwd) lines.push(`Working directory: ${chips.cwd}`);
  if (chips?.git) {
    const { branch, dirty } = chips.git;
    lines.push(`Git branch: ${branch}${dirty ? ` (${dirty} changed files)` : ""}`);
  }
  if (chips?.runtime) lines.push(`Runtime: ${chips.runtime}`);
  return lines;
}

export function buildContext(tab: Tab, attachedId?: string | null): AiContext {
  const lines = chipLines(tab);

  const commands = tab.blocks.filter((b): b is Block => b.kind === "command");
  const attached = commands.find((b) => b.id === attachedId);
  const recent = commands.filter((b) => b !== attached).slice(-RECENT_BLOCKS);
  if (recent.length) {
    lines.push("", "Recent commands, oldest first:");
    recent.forEach((b) => lines.push("", describe(b, RECENT_CHARS)));
  }
  if (attached) {
    lines.push("", "The question is about this command:", "", describe(attached, ATTACHED_CHARS));
  }
  return { context: lines.join("\n"), label: attached?.command };
}

/** Lighter context for autosuggest: where the user is and their latest commands, without output. */
export function suggestContext(tab: Tab, history: readonly string[]): string {
  const lines = chipLines(tab);
  const recent = [...new Set(history.slice().reverse())].slice(0, SUGGEST_COMMANDS).reverse();
  if (recent.length) lines.push("", "Recent commands, oldest first:", ...recent);
  return lines.join("\n");
}
