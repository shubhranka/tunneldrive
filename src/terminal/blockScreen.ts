// Plays a block's output through a headless xterm.js, so anything a program draws
// (progress bars, spinners, cursor moves and absolute positioning, scroll regions,
// erases, wide characters, wrapping at the terminal width) shows as a terminal would.
import { Terminal, type IBufferCell, type IBufferLine } from "@xterm/headless";
import { useEffect, useMemo, useState } from "react";
import { paletteColor, parseAnsi, type AnsiSegment, type AnsiStyle } from "../lib/ansi";
import { normalizeOutput } from "../lib/output";
import type { Block } from "../types";
import { terminalSize } from "./sessions";

const SCROLLBACK = 50_000;
/** Finished blocks whose rendering is kept, so switching tabs doesn't replay them. */
const FINISHED_CACHE = 200;

type Size = { cols: number; rows: number };
type Rendered = { raw: string; segments: AnsiSegment[] };

const NO_STYLE: AnsiStyle = {};
const styles = new Map<string, AnsiStyle>();

function color(rgb: boolean, palette: boolean, value: number): string | undefined {
  if (palette) return paletteColor(value);
  if (rgb) return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
  return undefined;
}

/** One shared object per distinct style, so equal styles compare equal by reference. */
function styleOf(cell: IBufferCell): AnsiStyle {
  if (cell.isAttributeDefault()) return NO_STYLE;
  const style: AnsiStyle = {
    fg: color(cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor()),
    bg: color(cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor()),
    bold: !!cell.isBold() || undefined,
    dim: !!cell.isDim() || undefined,
    italic: !!cell.isItalic() || undefined,
    underline: !!cell.isUnderline() || undefined,
    inverse: !!cell.isInverse() || undefined,
  };
  const key = JSON.stringify(style);
  let shared = styles.get(key);
  if (!shared) styles.set(key, (shared = style));
  return shared;
}

function push(segments: AnsiSegment[], text: string, style: AnsiStyle) {
  const prev = segments[segments.length - 1];
  if (prev && prev.style === style) prev.text += text;
  else segments.push({ text, style });
}

function isBlank(cell: IBufferCell): boolean {
  const ch = cell.getChars();
  return (ch === "" || ch === " ") && cell.isBgDefault() && !cell.isInverse();
}

function rowSegments(line: IBufferLine, cell: IBufferCell): AnsiSegment[] {
  let end = line.length;
  while (end > 0 && isBlank(line.getCell(end - 1, cell)!)) end--;
  const segments: AnsiSegment[] = [];
  for (let x = 0; x < end; x++) {
    line.getCell(x, cell);
    // The second half of a wide character.
    if (cell.getWidth() === 0) continue;
    push(segments, cell.getChars() || " ", styleOf(cell));
  }
  return segments;
}

/**
 * Length of the longest end of `fed` that starts `raw`, when the store trimmed
 * the output's start; it trims at line starts (appendCapped).
 */
function overlap(fed: string, raw: string): number {
  for (let p = fed.indexOf("\n") + 1; p > 0; p = fed.indexOf("\n", p) + 1) {
    if (raw.startsWith(fed.slice(p))) return fed.length - p;
  }
  return 0;
}

/** A terminal fed one block's output as it grows. */
export class BlockScreen {
  private term: Terminal;
  private fed = "";
  /** Rendered rows above the viewport; they only change on resize or clear. */
  private cached: AnsiSegment[][] = [];

  constructor(private size: Size) {
    this.term = this.create();
  }

  private create(): Terminal {
    this.cached = [];
    return new Terminal({
      cols: this.size.cols,
      rows: this.size.rows,
      scrollback: SCROLLBACK,
      allowProposedApi: true,
    });
  }

  /** Writes what `raw` adds to the output fed so far; `done` runs once it is parsed. */
  feed(raw: string, size: Size, done: () => void) {
    if (size.cols !== this.size.cols || size.rows !== this.size.rows) {
      this.size = size;
      this.term.resize(size.cols, size.rows);
      this.cached = [];
    }
    let delta: string;
    if (raw.startsWith(this.fed)) delta = raw.slice(this.fed.length);
    else {
      const kept = overlap(this.fed, raw);
      if (kept > 0) delta = raw.slice(kept);
      else {
        this.term.dispose();
        this.term = this.create();
        delta = raw;
      }
    }
    this.fed = raw;
    this.term.write(delta, done);
  }

  /** The screen and scrollback as styled text; wrapped rows join their line. */
  segments(): AnsiSegment[] {
    const buffer = this.term.buffer.active;
    const cell = buffer.getNullCell();
    // Once the scrollback is full, rows shift up as old ones drop off.
    if (buffer.length >= this.size.rows + SCROLLBACK || this.cached.length > buffer.baseY) {
      this.cached = [];
    }
    for (let y = this.cached.length; y < buffer.baseY; y++) {
      this.cached.push(rowSegments(buffer.getLine(y)!, cell));
    }
    const rows = [...this.cached];
    for (let y = buffer.baseY; y < buffer.length; y++) {
      rows.push(rowSegments(buffer.getLine(y)!, cell));
    }
    let last = rows.length;
    while (last > 0 && rows[last - 1].length === 0) last--;

    const segments: AnsiSegment[] = [];
    for (let y = 0; y < last; y++) {
      if (y > 0 && !buffer.getLine(y)!.isWrapped) push(segments, "\n", NO_STYLE);
      for (const seg of rows[y]) push(segments, seg.text, seg.style);
    }
    return segments;
  }

  dispose() {
    this.term.dispose();
  }
}

/** Plays `raw` through a fresh terminal; for tests. */
export function emulate(raw: string, size: Size): Promise<AnsiSegment[]> {
  const screen = new BlockScreen(size);
  return new Promise((resolve) =>
    screen.feed(raw, size, () => {
      resolve(screen.segments());
      screen.dispose();
    }),
  );
}

const finished = new Map<string, Rendered>();

function remember(id: string, rendered: Rendered) {
  finished.delete(id);
  finished.set(id, rendered);
  if (finished.size > FINISHED_CACHE) finished.delete(finished.keys().next().value!);
}

/**
 * A block's output as styled text. The first paint uses a quick line model;
 * the terminal's rendering replaces it once parsed, at most once a frame.
 */
export function useBlockOutput(block: Block): AnsiSegment[] {
  const { id, output, exitCode } = block;
  const [rendered, setRendered] = useState<Rendered | null>(null);
  // The running block's terminal and the newest output it has parsed.
  const [live] = useState(() => ({
    screen: null as BlockScreen | null,
    parsed: "",
    done: false,
    frame: 0,
  }));

  useEffect(() => {
    if (finished.get(id)?.raw === output) return;
    const screen = (live.screen ??= new BlockScreen(terminalSize()));
    screen.feed(output, terminalSize(), () => {
      if (live.screen !== screen) return;
      live.parsed = output;
      live.done = exitCode !== null;
      live.frame ||= requestAnimationFrame(() => {
        live.frame = 0;
        if (live.screen !== screen) return;
        const next = { raw: live.parsed, segments: screen.segments() };
        setRendered(next);
        if (live.done) {
          remember(id, next);
          screen.dispose();
          live.screen = null;
        }
      });
    });
  }, [id, output, exitCode, live]);

  useEffect(
    () => () => {
      cancelAnimationFrame(live.frame);
      live.frame = 0;
      live.screen?.dispose();
      live.screen = null;
    },
    [live],
  );

  const cached = finished.get(id);
  const current = cached?.raw === output ? cached : rendered;
  const quick = useMemo(
    () => (current ? null : parseAnsi(normalizeOutput(output))),
    [current, output],
  );
  return current?.segments ?? quick!;
}
