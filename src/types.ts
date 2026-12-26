export type InputMode = "cmd" | "ask";

export type ShellKind = "zsh" | "bash" | "fish" | "other";

export type SessionStatus = "starting" | "ready" | "running" | "exited";

export type DiffLine = { kind: "add" | "del" | "ctx"; text: string };

/** Replaces `old` (exact text, found once) with `new`; an empty `old` creates the file. */
export type FileEdit = { path: string; old: string; new: string };

export type SuggestedFix = {
  explanation: string;
  edits: FileEdit[];
  /** What to run after the edits (often the failed command again). */
  command: string | null;
  /** Why suggested edits were dropped. */
  note: string | null;
};

export type FixState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      fix: SuggestedFix;
      applying?: boolean;
      /** Backup id once the edits are written; Undo restores it. */
      backup?: string;
      applyError?: string;
    };

/** A command run in the shell. */
export type Block = {
  kind: "command";
  id: string;
  cwd: string;
  /** Absolute cwd, when the shell reported it. */
  cwdPath?: string;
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
  /** Still running well after Stop was pressed, so Stop becomes Force stop. */
  stuck?: boolean;
  fix?: FixState;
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
  /** How many secrets were hidden from the model in this request. */
  hidden?: number;
  /** The command the question was about, when one was attached (⌘I). */
  contextLabel?: string;
};

export type AgentAction =
  | { type: "run"; command: string }
  /** `note` says why the edits can't be applied; they are empty then. */
  | { type: "edit"; edits: FileEdit[]; note: string | null }
  | { type: "done"; summary: string };

/**
 * thinking: waiting for the model; pending: waiting for approval; running: the
 * command runs or the edits are being written; done: finished (or applied);
 * skipped/stopped: by the user; error: the model or the step failed.
 */
export type AgentStepStatus =
  "thinking" | "pending" | "running" | "done" | "skipped" | "stopped" | "error";

/** One step of an agent task; the task's steps follow each other in the tab. */
export type AgentBlock = {
  kind: "agent";
  id: string;
  runId: string;
  /** Set on the task's first step, which shows it. */
  task?: string;
  thought?: string;
  action?: AgentAction;
  status: AgentStepStatus;
  error?: string;
  /** Backup id once edits are written. */
  backup?: string;
  /** The command looks destructive, so it always waits for approval. */
  risky?: boolean;
};

/** An agent task in a tab. */
export type AgentRun = {
  id: string;
  tabId: string;
  task: string;
  /** Run safe steps without asking. */
  autoRun: boolean;
  status: "working" | "finished" | "stopped";
  steps: number;
};

export type Entry = Block | AiBlock | AgentBlock;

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
  /** Where the shell starts; the home directory when unset or missing. */
  startCwd?: string;
  context?: ContextChips;
  /** A full-screen program (vim, less, htop) owns the terminal. */
  altScreen: boolean;
  /** Command text sent to the shell, used when the shell doesn't report it (bash). */
  pendingCommand?: string;
  /** Where the pending command came from; copied to its block as `source`. */
  pendingSource?: string;
};

export type SidebarItem = { id: string; label: string };

/** A named command sequence; `{{name}}` placeholders are filled in when it runs. */
export type Workflow = { id: string; name: string; commands: string[] };

export type ProviderKind = "claude" | "openai" | "ollama";

export type ProviderSettings = { baseUrl: string; fastModel: string; strongModel: string };

export type AiSettings = {
  provider: ProviderKind;
  autoFix: boolean;
  autosuggest: boolean;
  /** Send nothing to the AI unless the user asks; overrides autoFix and autosuggest. */
  manualOnly: boolean;
  /** Replace secrets with placeholders before sending; the reply gets the real values back. */
  maskSecrets: boolean;
  /** The user's own patterns to hide (regular expressions). */
  hidePatterns: string[];
  /** The user's commands that take a secret, like `mytool -k {secret}`. */
  hideCommands: string[];
} & Record<ProviderKind, ProviderSettings>;

/** Where a provider's API key comes from; null when there is none. */
export type KeySource = "keychain" | "env" | null;
