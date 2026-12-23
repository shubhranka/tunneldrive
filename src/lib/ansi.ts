export type AnsiStyle = {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
};

export type AnsiSegment = { text: string; style: AnsiStyle };

// CSI sequences (ESC [ params final) and OSC sequences (ESC ] ... BEL/ST).
const ESCAPE_RE = /\x1b\[([0-9;?]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

const CUBE_STEPS = [0, 95, 135, 175, 215, 255];

export function paletteColor(n: number): string | undefined {
  if (n < 0 || n > 255) return undefined;
  if (n < 16) return `var(--ansi-${n})`;
  if (n < 232) {
    const i = n - 16;
    const r = CUBE_STEPS[Math.floor(i / 36)];
    const g = CUBE_STEPS[Math.floor(i / 6) % 6];
    const b = CUBE_STEPS[i % 6];
    return `rgb(${r}, ${g}, ${b})`;
  }
  const v = 8 + (n - 232) * 10;
  return `rgb(${v}, ${v}, ${v})`;
}

/** Reads a 38/48 extended colour starting at codes[i]; returns the colour and how many codes it used. */
function extendedColor(codes: number[], i: number): [string | undefined, number] {
  if (codes[i + 1] === 5) return [paletteColor(codes[i + 2]), 3];
  if (codes[i + 1] === 2) {
    const [r, g, b] = codes.slice(i + 2, i + 5);
    if ([r, g, b].some((c) => c === undefined || c > 255)) return [undefined, 5];
    return [`rgb(${r}, ${g}, ${b})`, 5];
  }
  return [undefined, 1];
}

function applySgr(style: AnsiStyle, params: string): AnsiStyle {
  const codes = params === "" ? [0] : params.split(";").map((p) => (p === "" ? 0 : Number(p)));
  let next = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i];
    if (c === 0) next = {};
    else if (c === 1) next.bold = true;
    else if (c === 2) next.dim = true;
    else if (c === 3) next.italic = true;
    else if (c === 4) next.underline = true;
    else if (c === 7) next.inverse = true;
    else if (c === 22) next.bold = next.dim = undefined;
    else if (c === 23) next.italic = undefined;
    else if (c === 24) next.underline = undefined;
    else if (c === 27) next.inverse = undefined;
    else if (c >= 30 && c <= 37) next.fg = paletteColor(c - 30);
    else if (c >= 90 && c <= 97) next.fg = paletteColor(c - 90 + 8);
    else if (c === 39) next.fg = undefined;
    else if (c >= 40 && c <= 47) next.bg = paletteColor(c - 40);
    else if (c >= 100 && c <= 107) next.bg = paletteColor(c - 100 + 8);
    else if (c === 49) next.bg = undefined;
    else if (c === 38 || c === 48) {
      const [color, used] = extendedColor(codes, i);
      if (c === 38) next.fg = color;
      else next.bg = color;
      i += used - 1;
    }
  }
  return next;
}

/** Splits terminal output into styled segments. Non-SGR escape sequences are dropped. */
export function parseAnsi(input: string): AnsiSegment[] {
  const segments: AnsiSegment[] = [];
  let style: AnsiStyle = {};
  let last = 0;

  const push = (text: string) => {
    if (!text) return;
    const prev = segments[segments.length - 1];
    if (prev && prev.style === style) prev.text += text;
    else segments.push({ text, style });
  };

  for (const m of input.matchAll(ESCAPE_RE)) {
    push(input.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[2] === "m") style = applySgr(style, m[1]);
  }
  push(input.slice(last));
  return segments;
}
