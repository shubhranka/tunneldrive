import { useMemo, type CSSProperties } from "react";
import { parseAnsi, type AnsiSegment, type AnsiStyle } from "../lib/ansi";

function toCss(style: AnsiStyle): CSSProperties | undefined {
  let { fg, bg } = style;
  if (style.inverse) [fg, bg] = [bg ?? "var(--bg-block)", fg ?? "var(--text-output)"];
  const css: CSSProperties = {};
  if (fg) css.color = fg;
  if (bg) css.background = bg;
  if (style.bold) css.fontWeight = 700;
  if (style.dim) css.opacity = 0.6;
  if (style.italic) css.fontStyle = "italic";
  if (style.underline) css.textDecoration = "underline";
  return Object.keys(css).length ? css : undefined;
}

export function AnsiText({ text }: { text: string }) {
  const segments = useMemo(() => parseAnsi(text), [text]);
  return <AnsiSegments segments={segments} />;
}

export function AnsiSegments({ segments }: { segments: AnsiSegment[] }) {
  return segments.map((seg, i) => {
    const css = toCss(seg.style);
    return css ? (
      <span key={i} style={css}>
        {seg.text}
      </span>
    ) : (
      seg.text
    );
  });
}
