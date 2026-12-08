import { parseAnsi } from "./ansi";

const SGR_RE = /\x1b\[[0-9;:]*m/g;

function applyBackspaces(line: string): string {
  const out: string[] = [];
  for (const ch of line) {
    if (ch === "\b") out.pop();
    else out.push(ch);
  }
  return out.join("");
}

/**
 * Carriage returns redraw a line in place (progress bars, spinners). Keep the
 * last non-empty redraw, carrying over colours set by the earlier ones.
 */
function collapseLine(line: string): string {
  if (line.includes("\b")) line = applyBackspaces(line);
  if (!line.includes("\r")) return line;
  const parts = line.split("\r");
  let last = parts.length - 1;
  while (last > 0 && parts[last] === "") last--;
  const carried = parts.slice(0, last).join("").match(SGR_RE)?.join("") ?? "";
  return carried + parts[last];
}

/** Turns raw PTY output into text that renders like a terminal would show it. */
export function normalizeOutput(raw: string): string {
  return raw.replace(/\r\n/g, "\n").split("\n").map(collapseLine).join("\n").replace(/\n$/, "");
}

/** Plain text for copying. */
export function plainOutput(raw: string): string {
  return parseAnsi(normalizeOutput(raw))
    .map((s) => s.text)
    .join("");
}

/** Appends output, keeping at most `limit` characters and cutting at a line start. */
export function appendCapped(
  current: string,
  data: string,
  limit: number,
): { output: string; truncated: boolean } {
  const output = current + data;
  if (output.length <= limit) return { output, truncated: false };
  const start = output.length - limit;
  const nextLine = output.indexOf("\n", start);
  return { output: output.slice(nextLine === -1 ? start : nextLine + 1), truncated: true };
}
