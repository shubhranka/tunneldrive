// Escape sequences for drawing in the terminal, and turning output back into text.

const ESC = "\x1b[";

const sgr = (open: string, close: string) => (text: string) =>
  `${ESC}${open}m${text}${ESC}${close}m`;

/** TunnelDrive's amber, as in the app (src/theme/tokens.css). */
export const accent = sgr("38;2;242;163;58", "39");
export const dim = sgr("2", "22");
export const bold = sgr("1", "22");
export const red = sgr("38;2;255;155;138", "39");
export const green = sgr("38;2;143;227;168", "39");
export const blue = sgr("38;2;122;162;247", "39");

export const clearToEnd = `${ESC}J`;
export const up = (n: number) => (n > 0 ? `${ESC}${n}A` : "");
export const right = (n: number) => (n > 0 ? `${ESC}${n}C` : "");
export const bracketedPaste = (on: boolean) => `${ESC}?2004${on ? "h" : "l"}`;
export const clearScreen = `${ESC}H${ESC}2J${ESC}3J`;

// SGR, other CSI sequences, OSC strings and single-character escapes.
const ESCAPES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

/** Text without escape sequences. */
export function strip(text: string): string {
  return text.replace(ESCAPES, "");
}

/** Characters the text takes up on screen (wide characters count as one). */
export function width(text: string): number {
  return [...strip(text)].length;
}

/** Output as plain text: escapes removed, carriage-return redraws collapsed. */
export function plainOutput(raw: string): string {
  return strip(raw)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const parts = line.split("\r").filter((p) => p !== "");
      return parts.length ? parts[parts.length - 1] : "";
    })
    .join("\n");
}

/** Text for the terminal: bare newlines become CRLF. */
export function crlf(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}
