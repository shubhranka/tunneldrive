// What TunnelDrive draws around the shell's output: the prompt, a status line
// after commands, fix cards and AI answers.

import { accent, blue, crlf, dim, green, red, width } from "./ansi.ts";
import {
  hiddenNote,
  type AgentAction,
  type AgentStepResult,
  type ContextChips,
  type FileEdit,
  type SuggestedFix,
} from "./protocol.ts";

/** `~/app git:(main*) ❯ `; the arrow turns red after a failure. */
export function prompt(cwd: string, context: ContextChips | undefined, failed: boolean): string {
  const git = context?.git;
  const branch = git ? " " + dim(`git:(${git.branch}${git.dirty ? "*" : ""})`) : "";
  return `${blue(cwd)}${branch} ${(failed ? red : accent)("❯")} `;
}

/** Commands quicker than this, that succeeded, get no status line. */
const QUIET_MS = 1000;

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  return `${minutes}m ${Math.round((ms % 60_000) / 1000)}s`;
}

/** How many matches Tab lists before saying how many more there are. */
const LISTED = 100;

/** Tab completion's matches in columns, like `ls`. */
export function matchList(matches: string[], cols: number): string {
  const shown = matches.slice(0, LISTED);
  const column = Math.max(...shown.map(width)) + 2;
  const perRow = Math.max(1, Math.floor(cols / column));
  const rows = Math.ceil(shown.length / perRow);
  let out = "";
  for (let r = 0; r < rows; r++) {
    const row = shown.filter((_, i) => i % rows === r);
    out +=
      row
        .map((m) => m + " ".repeat(column - width(m)))
        .join("")
        .trimEnd() + "\r\n";
  }
  const more = matches.length - shown.length;
  return more > 0 ? out + note(`…and ${more} more`) : out;
}

/** `✗ exit 1 · 1.2s` after a failure, `✓ 3.4s` after a slow success, else nothing. */
export function statusLine(exitCode: number | null, ms: number): string {
  if (exitCode !== null && exitCode !== 0) {
    return red(`✗ exit ${exitCode}`) + dim(` · ${formatDuration(ms)}`) + "\r\n";
  }
  return ms >= QUIET_MS ? dim(`${green("✓")} ${formatDuration(ms)}`) + "\r\n" : "";
}

/** Splits text into lines of at most `max` characters, breaking at spaces. */
export function wrap(text: string, max: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/ +/)) {
      if (line && line.length + 1 + word.length > max) {
        lines.push(line);
        line = "";
      }
      line = line ? `${line} ${word}` : word;
      while (line.length > max) {
        lines.push(line.slice(0, max));
        line = line.slice(max);
      }
    }
    lines.push(line);
  }
  return lines;
}

/**
 * What Tab does with a fix: write the edits, put its command on the input line,
 * or nothing. It never runs anything; that takes Enter.
 */
export function fixAction(fix: SuggestedFix): string | null {
  if (fix.edits.length) return "apply fix";
  return fix.command ? "insert command" : null;
}

/** Each edit's path, then its removed and added lines. */
function diffLines(edits: FileEdit[], bar: string): string[] {
  const lines: string[] = [];
  for (const edit of edits) {
    lines.push(bar + dim(edit.path));
    for (const l of edit.old ? edit.old.split("\n") : []) lines.push(bar + red(`- ${l}`));
    for (const l of edit.new.split("\n")) lines.push(bar + green(`+ ${l}`));
  }
  return lines;
}

/** The card shown under a failed command. */
export function fixCard(fix: SuggestedFix, cols: number, hidden = 0): string {
  const inner = Math.max(20, Math.min(cols, 100) - 2);
  const bar = accent("│") + " ";
  const lines = [accent("╭─ ✦ ") + "Suggested fix" + dim(hiddenNote(hidden))];
  for (const line of wrap(fix.explanation.trim(), inner)) lines.push(bar + line);
  lines.push(...diffLines(fix.edits, bar));
  if (fix.command) lines.push(bar + dim("$ ") + fix.command);
  if (fix.note) for (const line of wrap(fix.note, inner)) lines.push(bar + dim(line));
  const action = fixAction(fix);
  const keys = [action && `⇥ ${action}`, "? explain", "esc dismiss"].filter(Boolean);
  lines.push(accent("╰─ ") + dim(keys.join(" · ")));
  return lines.join("\r\n") + "\r\n";
}

/** Step `n` of an agent task: its reasoning, then the command or the edits it proposes. */
export function agentStep(n: number, step: AgentStepResult, cols: number): string {
  const inner = Math.max(20, Math.min(cols, 100) - 5);
  const bar = accent("│") + "    ";
  const { action } = step;
  if (action.type === "done") {
    const [first, ...rest] = wrap(action.summary.trim() || "Finished.", inner);
    return [green("✓ ") + "Done: " + first, ...rest.map((l) => "  " + l)].join("\r\n") + "\r\n";
  }
  const [first, ...rest] = wrap(step.thought.trim(), inner);
  const lines = [accent("✦ ") + dim(String(n).padEnd(3)) + first, ...rest.map((l) => bar + l)];
  if (action.type === "run") {
    action.command.split("\n").forEach((l, i) => lines.push(bar + dim(i ? "  " : "$ ") + l));
  } else {
    lines.push(...diffLines(action.edits, bar));
    if (action.note) for (const l of wrap(action.note, inner)) lines.push(bar + dim(l));
  }
  return lines.join("\r\n") + "\r\n";
}

/** The keys for a step waiting for approval, shown in place of the prompt. */
export function approvalKeys(
  action: AgentAction | "retry",
  autoRun: boolean,
  risky: boolean,
): string {
  const verb = action === "retry" ? "retry" : action.type === "edit" ? "apply" : "run";
  const keys = [`⏎ ${verb}`];
  if (action !== "retry") keys.push("s skip", `a auto-run safe steps: ${onOff(autoRun)}`);
  keys.push("esc stop");
  return (risky ? red("risky · ") : "") + dim(keys.join(" · "));
}

const onOff = (on: boolean) => (on ? "on" : "off");

const FENCE = /^\s*(```|~~~)\s*([\w-]*)\s*$/;
const SHELL_LANGS = new Set(["", "sh", "bash", "zsh", "fish", "shell", "console", "shellsession"]);

/** Shell commands from fenced code blocks, as the app turns into Run chips. */
export function shellCommands(markdown: string): string[] {
  const commands: string[] = [];
  let block: { lang: string; lines: string[] } | null = null;
  for (const line of markdown.split("\n")) {
    const fence = FENCE.exec(line);
    if (block) {
      if (fence && !fence[2]) {
        const lines = block.lines.filter((l) => l.trim());
        const prompted = lines.length > 0 && lines.every((l) => /^\s*\$ /.test(l));
        const command = (prompted ? lines.map((l) => l.replace(/^\s*\$ /, "")) : lines)
          .join("\n")
          .trim();
        if (SHELL_LANGS.has(block.lang) && command) commands.push(command);
        block = null;
      } else {
        block.lines.push(line);
      }
    } else if (fence) {
      block = { lang: fence[2].toLowerCase(), lines: [] };
    }
  }
  return commands;
}

/**
 * Formats an answer as it streams: code blocks in the accent colour, fences
 * dim. Text is written as it arrives; styling switches at line breaks.
 */
export class AnswerWriter {
  private line = "";
  private inCode = false;
  text = "";

  write(delta: string): string {
    let out = "";
    for (const part of delta.split(/(\n)/)) {
      if (part === "\n") {
        if (FENCE.test(this.line)) this.inCode = !this.inCode;
        this.line = "";
        out += "\r\n";
      } else if (part) {
        this.line += part;
        const fence = FENCE.test(this.line) || /^\s*(```|~~~)/.test(this.line);
        out += fence ? dim(part) : this.inCode ? accent(part) : part;
      }
    }
    this.text += delta;
    return out;
  }

  /** Ends the answer on a fresh line. */
  end(): string {
    const out = this.line ? "\r\n" : "";
    this.line = "";
    return out;
  }
}

/** Screen rows that `text` (lines ending in CRLF) takes up on `cols` columns. */
export function rowsOf(text: string, cols: number): number {
  const lines = text.split("\r\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.reduce((rows, line) => rows + Math.max(1, Math.ceil(width(line) / cols)), 0);
}

/** A dim note line, e.g. "✓ Applied fix". */
export function note(text: string): string {
  return crlf(dim(text)) + "\r\n";
}

export function errorLine(text: string): string {
  return red(crlf(text)) + "\r\n";
}
