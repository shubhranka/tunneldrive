export type InputMode = "cmd" | "ask";

export type ShellKind = "zsh" | "bash" | "fish" | "other";

export type SessionStatus = "starting" | "ready" | "running" | "exited";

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
  /** Raw output, may contain ANSI escape sequences and carriage returns. */
  output: string;
  /** True when the start of the output was dropped to stay under the size cap. */
  truncated?: boolean;
  /** null while the command is still running. */
  exitCode: number | null;
  startedAt?: number;
  durationMs?: number;
  fix?: SuggestedFix;
};

export type ContextChips = {
  cwd: string;
  git?: { branch: string; dirty: number } | null;
  runtime?: string | null;
};

export type Tab = {
  id: string;
  /** Fixed title; when empty the tab is labelled after its cwd. */
  title: string;
  blocks: Block[];
  status: SessionStatus;
  shell?: ShellKind;
  /** Absolute cwd reported by the shell. */
  cwd?: string;
  context?: ContextChips;
  /** A full-screen program (vim, less, htop) owns the terminal. */
  altScreen: boolean;
  /** Command text sent to the shell, used when the shell doesn't report it (bash). */
  pendingCommand?: string;
};

export type SidebarItem = { id: string; label: string };
