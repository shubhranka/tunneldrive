// The input line at the prompt: TunnelDrive edits the command itself (like the
// app's composer) and sends it to the shell whole, so it can show ghost text.

import { clearToEnd, dim, right, up, width } from "./ansi.ts";

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * Splits terminal input into keys: one escape sequence, one character, or a
 * whole bracketed paste each.
 */
export function tokenize(data: string): string[] {
  const keys: string[] = [];
  let i = 0;
  while (i < data.length) {
    if (data.startsWith(PASTE_START, i)) {
      const end = data.indexOf(PASTE_END, i);
      const stop = end === -1 ? data.length : end + PASTE_END.length;
      keys.push(data.slice(i, stop));
      i = stop;
    } else if (data[i] === "\x1b" && i + 1 < data.length) {
      let j = i + 1;
      if (data[j] === "[") {
        j++;
        while (j < data.length && /[0-9;?]/.test(data[j])) j++;
        j++;
      } else if (data[j] === "O") {
        j += 2;
      } else {
        j++;
      }
      keys.push(data.slice(i, Math.min(j, data.length)));
      i = j;
    } else {
      const ch = String.fromCodePoint(data.codePointAt(i)!);
      keys.push(ch);
      i += ch.length;
    }
  }
  return keys;
}

export type KeyResult =
  /** The line changed; redraw it. */
  | "edit"
  | "submit"
  | "interrupt"
  /** Ctrl-D on an empty line. */
  | "eof"
  | "clear"
  /** Tab with no ghost text to accept. */
  | "tab"
  | "escape"
  | "none";

const isWordChar = (ch: string | undefined) => ch !== undefined && /[\w\-./~]/.test(ch);

export class LineEditor {
  buffer = "";
  cursor = 0;
  /** Suggested continuation, shown dim after the cursor when it's at the end. */
  ghost = "";
  /** Shared with the session, oldest first. */
  history: string[] = [];

  /** Which row of the input area the cursor is on, from the last render. */
  private row = 0;
  private historyIndex: number | undefined;
  private draft = "";

  handle(key: string): KeyResult {
    if (key.startsWith(PASTE_START)) {
      const text = key.slice(PASTE_START.length).replace(PASTE_END, "").replace(/\r\n?/g, "\n");
      this.insert(text);
      // Pasted lines run, as in a shell.
      return text.includes("\n") ? "submit" : "edit";
    }
    switch (key) {
      case "\r":
      case "\n":
        return "submit";
      case "\x03":
        return "interrupt";
      case "\x04":
        if (!this.buffer) return "eof";
        return this.deleteRange(this.cursor, this.cursor + 1);
      case "\x0c":
        return "clear";
      case "\t":
        return this.acceptGhost() ? "edit" : "tab";
      case "\x1b":
        return "escape";
      case "\x7f":
      case "\b":
        return this.deleteRange(this.cursor - 1, this.cursor);
      case "\x1b[3~":
        return this.deleteRange(this.cursor, this.cursor + 1);
      case "\x15":
        return this.deleteRange(0, this.cursor);
      case "\x0b":
        return this.deleteRange(this.cursor, this.buffer.length);
      case "\x17":
      case "\x1b\x7f":
        return this.deleteRange(this.wordStart(), this.cursor);
      case "\x1b[D":
      case "\x02":
        return this.move(this.cursor - 1);
      case "\x1b[C":
      case "\x06":
        // At the end of the line, → takes the suggestion (as in fish).
        if (this.cursor === this.buffer.length && this.acceptGhost()) return "edit";
        return this.move(this.cursor + 1);
      case "\x1b[H":
      case "\x1bOH":
      case "\x01":
        return this.move(0);
      case "\x1b[F":
      case "\x1bOF":
      case "\x05":
        if (this.cursor === this.buffer.length && this.acceptGhost()) return "edit";
        return this.move(this.buffer.length);
      case "\x1b[1;5D":
      case "\x1b[1;3D":
      case "\x1bb":
        return this.move(this.wordStart());
      case "\x1b[1;5C":
      case "\x1b[1;3C":
      case "\x1bf":
        return this.move(this.wordEnd());
      case "\x1b[A":
        return this.recall(-1);
      case "\x1b[B":
        return this.recall(1);
    }
    if (key.startsWith("\x1b") || key < " " || key === "\x7f") return "none";
    this.insert(key);
    return "edit";
  }

  /** Clears the line for the next command. */
  reset(): void {
    this.buffer = "";
    this.cursor = 0;
    this.ghost = "";
    this.historyIndex = undefined;
  }

  /**
   * Redraws the prompt and the line in place, with the ghost text (or, on an
   * empty line, `hint`) dim after the cursor.
   */
  render(prompt: string, cols: number, hint = ""): string {
    const atEnd = this.cursor === this.buffer.length;
    const tail = (atEnd && this.ghost) || (this.buffer ? "" : hint);
    return this.draw(prompt, cols, tail, this.cursor);
  }

  /** Redraws the line as run (no ghost text) and moves below it. */
  finish(prompt: string, cols: number): string {
    const text = this.draw(prompt, cols, "", this.buffer.length) + "\r\n";
    this.row = 0;
    return text;
  }

  /** Clears the prompt area so something can be printed in its place. */
  erase(): string {
    const text = up(this.row) + "\r" + clearToEnd;
    this.row = 0;
    return text;
  }

  private draw(prompt: string, cols: number, tail: string, cursor: number): string {
    const lines = this.buffer.split("\n");
    let out = up(this.row) + "\r" + clearToEnd + prompt + lines.join("\r\n") + (tail && dim(tail));
    // Multi-line input only comes from pastes, which run at once: leave the
    // cursor at the end for `finish`.
    if (lines.length > 1) {
      this.row = 0;
      return out;
    }
    const start = width(prompt);
    const end = start + width(this.buffer) + width(tail);
    // A full last row leaves the cursor waiting to wrap; make the wrap happen.
    if (end > 0 && end % cols === 0) out += "\r\n";
    const target = start + width(this.buffer.slice(0, cursor));
    const targetRow = Math.floor(target / cols);
    out += up(Math.floor(end / cols) - targetRow) + "\r" + right(target % cols);
    this.row = targetRow;
    return out;
  }

  private insert(text: string): void {
    this.buffer = this.buffer.slice(0, this.cursor) + text + this.buffer.slice(this.cursor);
    this.cursor += text.length;
    this.historyIndex = undefined;
  }

  private deleteRange(from: number, to: number): KeyResult {
    from = Math.max(0, from);
    to = Math.min(this.buffer.length, to);
    if (from >= to) return "none";
    this.buffer = this.buffer.slice(0, from) + this.buffer.slice(to);
    this.cursor = from;
    this.historyIndex = undefined;
    return "edit";
  }

  private move(to: number): KeyResult {
    const next = Math.max(0, Math.min(this.buffer.length, to));
    if (next === this.cursor) return "none";
    this.cursor = next;
    return "edit";
  }

  private acceptGhost(): boolean {
    if (!this.ghost) return false;
    this.cursor = this.buffer.length;
    this.insert(this.ghost);
    this.ghost = "";
    return true;
  }

  private wordStart(): number {
    let i = this.cursor;
    while (i > 0 && !isWordChar(this.buffer[i - 1])) i--;
    while (i > 0 && isWordChar(this.buffer[i - 1])) i--;
    return i;
  }

  private wordEnd(): number {
    let i = this.cursor;
    while (i < this.buffer.length && !isWordChar(this.buffer[i])) i++;
    while (i < this.buffer.length && isWordChar(this.buffer[i])) i++;
    return i;
  }

  /** ↑/↓ through history, keeping what was typed to come back to. */
  private recall(step: number): KeyResult {
    const index = (this.historyIndex ?? this.history.length) + step;
    if (index < 0 || index > this.history.length) return "none";
    if (this.historyIndex === undefined) this.draft = this.buffer;
    this.historyIndex = index === this.history.length ? undefined : index;
    this.buffer = this.historyIndex === undefined ? this.draft : this.history[index];
    this.cursor = this.buffer.length;
    return "edit";
  }
}
