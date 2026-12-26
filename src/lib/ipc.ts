// Typed wrappers over the Rust commands in src-tauri/src (pty.rs, store.rs, ai/commands.rs).
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type {
  AgentAction,
  AiBlock,
  AiSettings,
  Block,
  ContextChips,
  FileEdit,
  KeySource,
  ProviderKind,
  ShellKind,
  SuggestedFix,
  Workflow,
} from "../types";

export type Cwd = { path: string; display: string };

export type PtyEvent =
  | { type: "output"; data: string }
  | { type: "commandStart"; command: string | null; cwd: Cwd | null }
  | { type: "commandEnd"; exitCode: number }
  | { type: "prompt"; cwd: Cwd | null }
  | { type: "altScreen"; active: boolean }
  | { type: "exit"; code: number | null };

/** False in a plain browser (`npm run dev`) and in tests, where the UI shows mock data. */
export const inTauri = isTauri;

export function ptySpawn(
  sessionId: string,
  cols: number,
  rows: number,
  cwd: string | undefined,
  onEvents: (events: PtyEvent[]) => void,
): Promise<ShellKind> {
  const onEvent = new Channel<PtyEvent[]>();
  onEvent.onmessage = onEvents;
  return invoke("pty_spawn", { sessionId, cols, rows, cwd, onEvent });
}

export function ptyWrite(sessionId: string, data: string): Promise<void> {
  return invoke("pty_write", { sessionId, data });
}

export function ptyResize(sessionId: string, cols: number, rows: number): Promise<void> {
  return invoke("pty_resize", { sessionId, cols, rows });
}

export function ptyKill(sessionId: string): Promise<void> {
  return invoke("pty_kill", { sessionId });
}

/** Sends Ctrl-D if the running program reads keys itself (a shell in a container, ssh, a REPL). */
export function ptyEndInput(sessionId: string): Promise<void> {
  return invoke("pty_end_input", { sessionId });
}

/** Ends the running command but not the shell: SIGTERM, then SIGKILL. */
export function ptyTerminate(sessionId: string): Promise<void> {
  return invoke("pty_terminate", { sessionId });
}

export function shellContext(sessionId: string, cwd: string): Promise<ContextChips> {
  return invoke("shell_context", { sessionId, cwd });
}

/** `input` with its last word completed as a path, and every match (folders end in `/`). */
export type Completion = { input: string; matches: string[] };

export function pathComplete(input: string, cwd: string): Promise<Completion | null> {
  return invoke("path_complete", { input, cwd });
}

// --- Updates ------------------------------------------------------------------

/** Downloads a newer version if there is one; resolves to its number. */
export function updateFetch(): Promise<string | null> {
  return invoke("update_fetch");
}

/** Restarts into the downloaded version. */
export function updateRestart(): Promise<void> {
  return invoke("update_restart");
}

// --- History and saved answers ---------------------------------------------

export function historyLoad(limit: number): Promise<string[]> {
  return invoke("history_load", { limit });
}

export function historyAdd(command: string): Promise<void> {
  return invoke("history_add", { command });
}

export type AskSummary = { id: string; question: string };

export type SavedAsk = AskSummary & {
  answer: string;
  contextLabel: string | null;
  model: string;
  createdAt: number;
};

export function asksRecent(limit: number): Promise<AskSummary[]> {
  return invoke("asks_recent", { limit });
}

export function askGet(id: string): Promise<SavedAsk | null> {
  return invoke("ask_get", { id });
}

export function askDelete(id: string): Promise<void> {
  return invoke("ask_delete", { id });
}

export function asksClear(): Promise<void> {
  return invoke("asks_clear");
}

// --- Workflows and open tabs -------------------------------------------------

/** Sorted by name. */
export function workflowsList(): Promise<Workflow[]> {
  return invoke("workflows_list");
}

/** Creates or replaces the workflow with this id. */
export function workflowSave(workflow: Workflow): Promise<void> {
  return invoke("workflow_save", { workflow });
}

export function workflowDelete(id: string): Promise<void> {
  return invoke("workflow_delete", { id });
}

/** `blocks`: the tab's finished commands and AI answers (missing in older saves). */
export type SavedTabs = {
  tabs: { title: string; cwd?: string; blocks?: (Block | AiBlock)[] }[];
  active: number;
};

/** Null on first launch. Stored as given, so check the shape. */
export function tabsLoad(): Promise<unknown> {
  return invoke("tabs_load");
}

export function tabsSave(tabs: SavedTabs): Promise<void> {
  return invoke("tabs_save", { tabs });
}

// --- AI -----------------------------------------------------------------------

export type AiEvent =
  /** `hidden`: secrets replaced with placeholders before sending. */
  | { type: "started"; provider: string; model: string; hidden?: number }
  | { type: "delta"; text: string }
  | { type: "done"; ask: AskSummary }
  /** `discard`: the model declined, so the partial answer shouldn't be shown. */
  | { type: "error"; message: string; discard: boolean };

export type AskRequest = {
  id: string;
  question: string;
  context: string;
  contextLabel?: string;
  shell?: ShellKind;
};

export function aiAsk(request: AskRequest, onEvents: (event: AiEvent) => void): Promise<void> {
  const onEvent = new Channel<AiEvent>();
  onEvent.onmessage = onEvents;
  return invoke("ai_ask", { request, onEvent });
}

export function aiCancel(id: string): Promise<void> {
  return invoke("ai_cancel", { id });
}

export type FixEvent =
  | { type: "started"; provider: string; model: string }
  | { type: "done"; fix: SuggestedFix }
  | { type: "error"; message: string };

export type FixRequest = {
  id: string;
  context: string;
  /** The failed command and its output; files named in it are shown to the model. */
  mentions: string;
  /** Absolute directory the command ran in. */
  cwd: string;
  shell?: ShellKind;
};

export function aiFix(request: FixRequest, onEvents: (event: FixEvent) => void): Promise<void> {
  const onEvent = new Channel<FixEvent>();
  onEvent.onmessage = onEvents;
  return invoke("ai_fix", { request, onEvent });
}

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type AgentStepResult = { thought: string; action: AgentAction };

export type AgentEvent =
  | { type: "started"; provider: string; model: string }
  | { type: "done"; step: AgentStepResult }
  | { type: "error"; message: string };

export type AgentRequest = {
  id: string;
  messages: ChatMessage[];
  /** Absolute current directory, to check edits against. */
  cwd?: string;
  shell?: ShellKind;
};

export function aiAgent(
  request: AgentRequest,
  onEvents: (event: AgentEvent) => void,
): Promise<void> {
  const onEvent = new Channel<AgentEvent>();
  onEvent.onmessage = onEvents;
  return invoke("ai_agent", { request, onEvent });
}

export type SuggestEvent =
  /** `suggestion` continues the input; null when the model had nothing to add. */
  { type: "done"; suggestion: string | null } | { type: "error"; message: string };

export type SuggestRequest = {
  id: string;
  input: string;
  context: string;
  /** Absolute cwd, for the diff behind a `git commit` message. */
  cwd?: string;
  sessionId?: string;
  shell?: ShellKind;
};

export function aiSuggest(
  request: SuggestRequest,
  onEvents: (event: SuggestEvent) => void,
): Promise<void> {
  const onEvent = new Channel<SuggestEvent>();
  onEvent.onmessage = onEvents;
  return invoke("ai_suggest", { request, onEvent });
}

/** Writes the edits after backing up the files; resolves to the backup id. */
export function fixApply(cwd: string, edits: FileEdit[]): Promise<string> {
  return invoke("fix_apply", { cwd, edits });
}

export function fixUndo(backup: string): Promise<void> {
  return invoke("fix_undo", { backup });
}

export type SettingsView = {
  settings: AiSettings;
  keys: Partial<Record<ProviderKind, KeySource>>;
  /** How many exact values are hidden from the AI; the values stay in the keychain. */
  hiddenValues: number;
};

export function aiSettingsGet(): Promise<SettingsView> {
  return invoke("ai_settings_get");
}

export function aiSettingsSet(settings: AiSettings): Promise<void> {
  return invoke("ai_settings_set", { settings });
}

/** Stores the key in the keychain; null removes it. */
export function apiKeySet(provider: ProviderKind, key: string | null): Promise<void> {
  return invoke("api_key_set", { provider, key });
}

/** Adds an exact value to hide from the AI; stored in the keychain. */
export function hiddenValueAdd(value: string): Promise<void> {
  return invoke("hidden_value_add", { value });
}

export function hiddenValuesClear(): Promise<void> {
  return invoke("hidden_values_clear");
}
