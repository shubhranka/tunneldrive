// Just enough Markdown for AI answers: prose with inline code and bold, and
// fenced code blocks (shell ones become runnable command chips).

export type Segment =
  | { type: "text"; text: string }
  /** `closed` is false while the closing fence hasn't streamed in yet. */
  | { type: "code"; lang: string; code: string; closed: boolean };

export type Inline = { type: "text" | "code" | "bold"; text: string };

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+-]*)/;
const SHELL_LANGS = new Set(["", "sh", "bash", "zsh", "fish", "shell", "console", "shellsession"]);

export function parseMarkdown(src: string): Segment[] {
  const segments: Segment[] = [];
  let text: string[] = [];
  let code: { fence: string; lang: string; lines: string[] } | null = null;

  const flushText = () => {
    const joined = text.join("\n").trim();
    if (joined) segments.push({ type: "text", text: joined });
    text = [];
  };

  for (const line of src.split("\n")) {
    if (code) {
      const close = line.trim();
      if (close.startsWith(code.fence) && close.replace(/[`~]/g, "") === "") {
        segments.push({ type: "code", lang: code.lang, code: code.lines.join("\n"), closed: true });
        code = null;
      } else code.lines.push(line);
      continue;
    }
    const open = FENCE.exec(line);
    if (open) {
      flushText();
      code = { fence: open[1], lang: open[2].toLowerCase(), lines: [] };
    } else text.push(line);
  }
  if (code)
    segments.push({ type: "code", lang: code.lang, code: code.lines.join("\n"), closed: false });
  flushText();
  return segments;
}

export function parseInline(text: string): Inline[] {
  return text
    .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)
    .filter(Boolean)
    .map((part) =>
      part.length > 2 && part.startsWith("`") && part.endsWith("`")
        ? { type: "code", text: part.slice(1, -1) }
        : part.length > 4 && part.startsWith("**") && part.endsWith("**")
          ? { type: "bold", text: part.slice(2, -2) }
          : { type: "text", text: part },
    );
}

/** The command a shell code block runs, or null for other languages. */
export function shellCommand(lang: string, code: string): string | null {
  if (!SHELL_LANGS.has(lang)) return null;
  const lines = code.split("\n").filter((l) => l.trim());
  // Strip prompts when every line has one (`$ npm test`).
  const prompted = lines.length > 0 && lines.every((l) => /^\s*\$ /.test(l));
  const command = (prompted ? lines.map((l) => l.replace(/^\s*\$ /, "")) : lines).join("\n");
  return command.trim() || null;
}
