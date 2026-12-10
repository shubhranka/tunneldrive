// Ghost-text autosuggest for the composer: history first (instant), then the
// fast AI model after a short pause.
import { suggestContext } from "../lib/aiContext";
import { aiCancel, aiSuggest, inTauri } from "../lib/ipc";
import { historySuggestion } from "../lib/suggest";
import { mockInput, mockSuggestion } from "../mocks/session";
import { selectActiveTab, useTerminal } from "../state/terminal";
import { aiUsable } from "./ai";

/** Idle time before asking the model. */
const AI_DELAY_MS = 300;
const AI_MIN_CHARS = 2;

let timer: ReturnType<typeof setTimeout> | undefined;
/** Request id of the model call in flight. */
let inFlight: string | null = null;
let seq = 0;

function report(error: unknown) {
  console.error("[TunnelDrive]", error);
}

function cancel() {
  clearTimeout(timer);
  timer = undefined;
  if (inFlight && inTauri()) aiCancel(inFlight).catch(report);
  inFlight = null;
}

/** Whether the composer still holds `input` at a ready prompt in `tabId`, with nothing suggested. */
function stillTyping(tabId: string, input: string): boolean {
  const s = useTerminal.getState();
  const tab = selectActiveTab(s);
  return (
    tab.id === tabId &&
    tab.status === "ready" &&
    s.mode === "cmd" &&
    s.input === input &&
    !s.suggestion
  );
}

function canAskAi(input: string): boolean {
  const { ai } = useTerminal.getState();
  return (
    !!ai?.settings.autosuggest &&
    !ai.settings.manualOnly &&
    aiUsable() &&
    !input.includes("\n") &&
    input.trim().length >= AI_MIN_CHARS
  );
}

function askModel(tabId: string, input: string) {
  timer = undefined;
  if (!stillTyping(tabId, input)) return;
  const show = (suggestion: string | null) => {
    if (suggestion && stillTyping(tabId, input)) useTerminal.setState({ suggestion });
  };
  if (!inTauri()) return show(input === mockInput ? mockSuggestion : null);

  const state = useTerminal.getState();
  const tab = selectActiveTab(state);
  const id = `suggest-${++seq}`;
  inFlight = id;
  aiSuggest(
    {
      id,
      input,
      context: suggestContext(tab, state.history),
      cwd: tab.cwd,
      sessionId: tab.id,
      shell: tab.shell === "other" ? undefined : tab.shell,
    },
    (event) => {
      if (inFlight !== id) return; // cancelled
      inFlight = null;
      if (event.type === "done") show(event.suggestion);
      else report(event.message);
    },
  ).catch(report);
}

/** Looks for a suggestion after the composer's text changed. */
export function suggestFor(tabId: string) {
  cancel();
  const { input, history } = useTerminal.getState();
  if (!input.trim() || !stillTyping(tabId, input)) return;
  const fromHistory = historySuggestion(input, history);
  if (fromHistory) useTerminal.setState({ suggestion: fromHistory });
  else if (canAskAi(input)) timer = setTimeout(() => askModel(tabId, input), AI_DELAY_MS);
}

/** Hides the suggestion and stops looking for one until the next edit. */
export function dismissSuggestion() {
  cancel();
  useTerminal.getState().dismissSuggestion();
}
