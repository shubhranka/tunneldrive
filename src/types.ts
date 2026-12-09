export type InputMode = "cmd" | "ask";

export type ShellKind = "zsh" | "bash" | "fish" | "other";

export type SessionStatus = "starting" | "ready" | "running" | "exited";

export type DiffLine = { kind: "add" | "del" | "ctx"; text: string };

export type SuggestedFix = {
  explanation: string;
  diff: DiffLine[];
};

/** A command run in the shell. */
export type Block = {
  kind: "command";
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
  /** Set when the command was run from an AI answer: "<ai block id>:<segment index>". */
  source?: string;
};

export type AiStatus = "streaming" | "done" | "error" | "cancelled";

/** A question to the AI and its streamed answer. */
export type AiBlock = {
  kind: "ai";
  id: string;
  question: string;
  /** Markdown, growing while it streams. */
  answer: string;
  status: AiStatus;
  error?: string;
  model?: string;
  /** The command the question was about, when one was attached (⌘I). */
  contextLabel?: string;
};

export type Entry = Block | AiBlock;

export type ContextChips = {
  cwd: string;
  git?: { branch: string; dirty: number } | null;
  runtime?: string | null;
};

export type Tab = {
  id: string;
  /** Fixed title; when empty the tab is labelled after its cwd. */
  title: string;
  blocks: Entry[];
  status: SessionStatus;
  shell?: ShellKind;
  /** Absolute cwd reported by the shell. */
  cwd?: string;
  context?: ContextChips;
  /** A full-screen program (vim, less, htop) owns the terminal. */
  altScreen: boolean;
  /** Command text sent to the shell, used when the shell doesn't report it (bash). */
  pendingCommand?: string;
  /** Where the pending command came from; copied to its block as `source`. */
  pendingSource?: string;
};

export type SidebarItem = { id: string; label: string };

export type ProviderKind = "claude" | "openai" | "ollama";

export type ProviderSettings = { baseUrl: string; fastModel: string; strongModel: string };

export type AiSettings = { provider: ProviderKind } & Record<ProviderKind, ProviderSettings>;

/** Where a provider's API key comes from; null when there is none. */
export type KeySource = "keychain" | "env" | null;
