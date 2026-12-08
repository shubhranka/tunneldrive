export type InputMode = "cmd" | "ask";

export type DiffLine = { kind: "add" | "del" | "ctx"; text: string };

export type SuggestedFix = {
  explanation: string;
  diff: DiffLine[];
};

export type Block = {
  id: string;
  cwd: string;
  gitBranch?: string;
  command: string;
  /** Raw output, may contain ANSI SGR escape sequences. */
  output: string;
  /** null while the command is still running. */
  exitCode: number | null;
  durationMs?: number;
  fix?: SuggestedFix;
};

export type Tab = {
  id: string;
  title: string;
  blocks: Block[];
};

export type ContextChips = {
  cwd: string;
  git?: { branch: string; dirty: number };
  runtime?: string;
};

export type SidebarItem = { id: string; label: string };
