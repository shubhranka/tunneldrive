import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { useTerminal } from "../state/terminal";
import styles from "./AltScreen.module.css";
import { attachAltScreen, resizeSession, sendInput } from "./sessions";

const ANSI_NAMES = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

/** xterm.js needs concrete colours, so read them from the design tokens. */
function themeFromTokens(accent: string): ITheme {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string) => css.getPropertyValue(name).trim();
  const theme: ITheme = {
    background: token("--bg-block"),
    foreground: token("--text"),
    cursor: accent,
    cursorAccent: token("--bg-block"),
    selectionBackground: token("--bg-toggle-on"),
  };
  ANSI_NAMES.forEach((name, i) => (theme[name] = token(`--ansi-${i}`)));
  return theme;
}

/** A live terminal for a tab while a full-screen program (vim, less, htop) runs. */
export function AltScreen({ tabId }: { tabId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const accent = useTerminal((s) => s.accent);

  useEffect(() => {
    const el = ref.current!;
    const css = getComputedStyle(document.documentElement);
    const term = new Terminal({
      fontFamily: css.getPropertyValue("--font-mono").trim(),
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      theme: themeFromTokens(accent),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);

    const resizeSub = term.onResize(({ cols, rows }) => resizeSession(tabId, cols, rows));
    const dataSub = term.onData((data) => sendInput(tabId, data));
    const detach = attachAltScreen(tabId, (data) => term.write(data));

    fit.fit();
    // A fresh emulator starts blank; nudging the size makes the program
    // redraw even when it already had these dimensions.
    resizeSession(tabId, term.cols, Math.max(2, term.rows - 1));
    resizeSession(tabId, term.cols, term.rows);
    term.focus();

    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(el);
    return () => {
      observer.disconnect();
      detach();
      dataSub.dispose();
      resizeSub.dispose();
      term.dispose();
    };
  }, [tabId, accent]);

  // FitAddon sizes to the parent's box, so the padding lives on a wrapper.
  return (
    <div className={styles.frame}>
      <div ref={ref} className={styles.screen} />
    </div>
  );
}
