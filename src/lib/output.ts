import { parseAnsi } from "./ansi";

// Control characters, CSI sequences, OSC sequences and two-byte escapes (ESC 7, ESC 8, …).
const TOKEN_RE =
  /\x1b\[([0-9;:?<=>]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[^[\]]|[\x00-\x08\x0a-\x1f]/g;

const RESET = "\x1b[0m";

/** One line of the screen: a character and the colour escapes in effect for each column. */
type Line = { chars: string[]; styles: string[] };

/**
 * Plays raw PTY output onto a line grid the way a terminal would: carriage
 * returns, backspaces and cursor moves redraw lines in place (progress bars,
 * spinners, `docker pull`'s per-layer lines). Lines don't wrap; the block wraps them.
 */
class Screen {
  lines: Line[] = [{ chars: [], styles: [] }];
  row = 0;
  col = 0;
  /** SGR escapes since the last reset, replayed for each cell. */
  style = "";
  saved = { row: 0, col: 0 };

  line(): Line {
    while (this.lines.length <= this.row) this.lines.push({ chars: [], styles: [] });
    return this.lines[this.row];
  }

  write(text: string) {
    const line = this.line();
    for (const ch of text) {
      while (line.chars.length < this.col) {
        line.chars.push(" ");
        line.styles.push("");
      }
      line.chars[this.col] = ch;
      line.styles[this.col] = this.style;
      this.col++;
    }
  }

  sgr(params: string, seq: string) {
    this.style = /^0*$/.test(params) ? "" : this.style + seq;
  }

  /** ESC[K: 0 erases to the end of the line, 1 to its start, 2 all of it. */
  eraseLine(mode: number) {
    const line = this.line();
    if (mode === 0) {
      line.chars.length = Math.min(line.chars.length, this.col);
      line.styles.length = line.chars.length;
    } else if (mode === 1) {
      for (let i = 0; i <= this.col && i < line.chars.length; i++) {
        line.chars[i] = " ";
        line.styles[i] = "";
      }
    } else {
      line.chars = [];
      line.styles = [];
    }
  }

  /** ESC[J: 0 erases below the cursor, 2 and 3 the whole screen. */
  eraseScreen(mode: number) {
    if (mode === 0) {
      this.eraseLine(0);
      this.lines.length = this.row + 1;
    } else if (mode >= 2) {
      this.lines = [{ chars: [], styles: [] }];
      this.row = this.col = 0;
    }
  }

  csi(params: string, final: string) {
    if (params.startsWith("?")) return;
    const n = Number(params.split(";")[0]) || 0;
    const count = Math.max(1, n);
    switch (final) {
      case "A":
        this.row = Math.max(0, this.row - count);
        break;
      case "B":
        this.row += count;
        break;
      case "C":
        this.col += count;
        break;
      case "D":
        this.col = Math.max(0, this.col - count);
        break;
      case "E":
        this.row += count;
        this.col = 0;
        break;
      case "F":
        this.row = Math.max(0, this.row - count);
        this.col = 0;
        break;
      case "G":
        this.col = count - 1;
        break;
      case "K":
        this.eraseLine(n);
        break;
      case "J":
        this.eraseScreen(n);
        break;
    }
  }

  control(ch: string) {
    if (ch === "\n") {
      this.row++;
      this.col = 0;
    } else if (ch === "\r") this.col = 0;
    else if (ch === "\b") this.col = Math.max(0, this.col - 1);
  }

  escape(seq: string) {
    if (seq === "\x1b7") this.saved = { row: this.row, col: this.col };
    else if (seq === "\x1b8") ({ row: this.row, col: this.col } = this.saved);
    else if (seq === "\x1bM") this.row = Math.max(0, this.row - 1);
  }

  toString(): string {
    let out = "";
    let current = "";
    for (let i = 0; i < this.lines.length; i++) {
      if (i > 0) out += "\n";
      const { chars, styles } = this.lines[i];
      for (let c = 0; c < chars.length; c++) {
        if (styles[c] !== current) {
          current = styles[c];
          out += RESET + current;
        }
        out += chars[c];
      }
    }
    return out;
  }
}

/** Turns raw PTY output into text (with colour escapes) that shows what a terminal would. */
export function normalizeOutput(raw: string): string {
  const screen = new Screen();
  let last = 0;
  for (const m of raw.matchAll(TOKEN_RE)) {
    screen.write(raw.slice(last, m.index));
    last = m.index + m[0].length;
    const token = m[0];
    if (m[2] !== undefined) {
      if (m[2] === "m") screen.sgr(m[1], token);
      else screen.csi(m[1], m[2]);
    } else if (token.length === 1) screen.control(token);
    else if (token[1] !== "]") screen.escape(token);
  }
  screen.write(raw.slice(last));
  return screen.toString().replace(/\n$/, "");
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
