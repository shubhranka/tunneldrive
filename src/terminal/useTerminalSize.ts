import { useEffect, type RefObject } from "react";
import { setTerminalSize } from "./sessions";

// Must match the block output styles in Block.module.css.
const FONT = '13px "JetBrains Mono", monospace';
const LINE_HEIGHT = 13 * 1.55;
const BLOCK_CHROME_X = 2 * 16 + 2; // padding + border

function charWidth(): number {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return 7.8;
  ctx.font = FONT;
  return ctx.measureText("M".repeat(100)).width / 100;
}

/** Keeps the shells' terminal size in sync with the area blocks are drawn in. */
export function useTerminalSize(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let width = 7.8;
    const update = () => {
      const style = getComputedStyle(el);
      const innerWidth =
        el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const innerHeight =
        el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      const cols = Math.floor((innerWidth - BLOCK_CHROME_X) / width);
      const rows = Math.floor(innerHeight / LINE_HEIGHT);
      if (cols > 0 && rows > 0) setTerminalSize(cols, rows);
    };
    // Measure once the bundled font is in, or widths come from the fallback font.
    (document.fonts?.ready ?? Promise.resolve()).then(() => {
      width = charWidth();
      update();
    });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
}
