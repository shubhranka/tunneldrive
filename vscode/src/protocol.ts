// Shapes of the sidecar commands' results and events this extension uses.
// They mirror src/lib/ipc.ts and src/types.ts in the repo root.

export type ShellKind = "zsh" | "bash" | "fish" | "other";

export type Cwd = { path: string; display: string };

export type PtyEvent =
  | { type: "output"; data: string }
  | { type: "commandStart"; command: string | null; cwd: Cwd | null }
  | { type: "commandEnd"; exitCode: number }
  | { type: "prompt"; cwd: Cwd | null }
  | { type: "altScreen"; active: boolean }
  | { type: "exit"; code: number | null };

export type ContextChips = {
  cwd: string;
  git?: { branch: string; dirty: number } | null;
  runtime?: string | null;
};

export type FileEdit = { path: string; old: string; new: string };

export type SuggestedFix = {
  explanation: string;
  edits: FileEdit[];
  command: string | null;
  note: string | null;
};

export type ProviderKind = "claude" | "openai" | "ollama";

export type ProviderSettings = { baseUrl: string; fastModel: string; strongModel: string };

export type AiSettings = {
  provider: ProviderKind;
  claude: ProviderSettings;
  openai: ProviderSettings;
  ollama: ProviderSettings;
  autoFix: boolean;
  autosuggest: boolean;
  manualOnly: boolean;
  /** Replace secrets with placeholders before sending; replies get the real values back. */
  maskSecrets: boolean;
  /** The user's own patterns to hide (regular expressions). */
  hidePatterns: string[];
  /** The user's commands that take a secret, like `mytool -k {secret}`. */
  hideCommands: string[];
};

export type SettingsView = {
  settings: AiSettings;
  keys: Partial<Record<ProviderKind, "keychain" | "env" | null>>;
  /** How many exact values are hidden from the AI; the values stay in the keychain. */
  hiddenValues: number;
};

/** `hidden`: how many secrets were replaced with placeholders before sending. */
export type AiEvent =
  | { type: "started"; provider: string; model: string; hidden: number }
  | { type: "delta"; text: string }
  | { type: "done" }
  | { type: "error"; message: string; discard: boolean };

export type FixEvent =
  | { type: "started"; provider: string; model: string; hidden: number }
  | { type: "done"; fix: SuggestedFix }
  | { type: "error"; message: string };

export type SuggestEvent =
  { type: "done"; suggestion: string | null } | { type: "error"; message: string };

/** Whether the chosen provider can be used: Ollama needs no key. */
export function aiUsable(view: SettingsView | undefined): boolean {
  if (!view) return false;
  const { provider } = view.settings;
  return provider === "ollama" || !!view.keys[provider];
}

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type AgentAction =
  | { type: "run"; command: string }
  /** `note` says why the edits can't be applied; they are empty then. */
  | { type: "edit"; edits: FileEdit[]; note: string | null }
  | { type: "done"; summary: string };

export type AgentStepResult = { thought: string; action: AgentAction };

export type AgentEvent =
  | { type: "started"; provider: string; model: string; hidden: number }
  | { type: "done"; step: AgentStepResult }
  | { type: "error"; message: string };

/** ` · 2 secrets hidden`, or nothing. */
export function hiddenNote(hidden: number | undefined): string {
  return hidden ? ` · ${hidden} secret${hidden === 1 ? "" : "s"} hidden` : "";
}
