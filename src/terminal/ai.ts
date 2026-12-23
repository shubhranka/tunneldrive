// Asks the AI from a tab and streams the answer into an AI block.
import { buildContext } from "../lib/aiContext";
import {
  aiAsk,
  aiCancel,
  aiSettingsGet,
  aiSettingsSet,
  askDelete,
  askGet,
  asksClear,
  asksRecent,
  historyLoad,
  inTauri,
  type AiEvent,
  type AskSummary,
} from "../lib/ipc";
import { mockAnswer } from "../mocks/session";
import { useTerminal } from "../state/terminal";
import type { AiBlock, AiSettings, SidebarItem } from "../types";

const RECENT_ASKS = 8;

function report(error: unknown) {
  console.error("[TunnelDrive]", error);
}

const toItem = (ask: AskSummary): SidebarItem => ({ id: ask.id, label: ask.question });

function updateAi(tabId: string, id: string, fn: (b: AiBlock) => AiBlock) {
  useTerminal.getState().updateTab(tabId, (t) => ({
    ...t,
    blocks: t.blocks.map((b) => (b.id === id && b.kind === "ai" ? fn(b) : b)),
  }));
}

function addBlock(tabId: string, block: AiBlock) {
  useTerminal.getState().updateTab(tabId, (t) => ({ ...t, blocks: [...t.blocks, block] }));
}

function onEvent(tabId: string, id: string, event: AiEvent) {
  updateAi(tabId, id, (b) => {
    if (b.status !== "streaming") return b; // cancelled
    switch (event.type) {
      case "started":
        return { ...b, model: event.model, hidden: event.hidden };
      case "delta":
        return { ...b, answer: b.answer + event.text };
      case "done":
        return { ...b, status: "done" };
      case "error":
        return {
          ...b,
          status: "error",
          error: event.message,
          answer: event.discard ? "" : b.answer,
        };
    }
  });
  if (event.type === "done") {
    useTerminal.setState((s) => ({
      recentAsks: [toItem(event.ask), ...s.recentAsks.filter((a) => a.id !== event.ask.id)].slice(
        0,
        RECENT_ASKS,
      ),
    }));
  }
}

/** Plays a canned answer so the browser preview shows the streaming UI. */
function mockStream(tabId: string, id: string) {
  const words = mockAnswer.split(/(?<=\s)/);
  onEvent(tabId, id, { type: "started", provider: "Preview", model: "preview" });
  words.forEach((text, i) =>
    setTimeout(() => onEvent(tabId, id, { type: "delta", text }), 15 * (i + 1)),
  );
  setTimeout(
    () => updateAi(tabId, id, (b) => (b.status === "streaming" ? { ...b, status: "done" } : b)),
    15 * (words.length + 1),
  );
}

/** Asks a question from a tab, optionally about one of its command blocks. */
export function askAi(tabId: string, question: string, attachedId?: string | null) {
  const tab = useTerminal.getState().tabs.find((t) => t.id === tabId);
  if (!tab) return;
  const id = crypto.randomUUID();
  const { context, label } = buildContext(tab, attachedId);
  addBlock(tabId, {
    kind: "ai",
    id,
    question,
    answer: "",
    status: "streaming",
    contextLabel: label,
  });

  if (!inTauri()) return mockStream(tabId, id);
  aiAsk(
    {
      id,
      question,
      context,
      contextLabel: label,
      shell: tab.shell === "other" ? undefined : tab.shell,
    },
    (e) => onEvent(tabId, id, e),
  ).catch((error) => onEvent(tabId, id, { type: "error", message: String(error), discard: false }));
}

export function cancelAsk(tabId: string, id: string) {
  updateAi(tabId, id, (b) => (b.status === "streaming" ? { ...b, status: "cancelled" } : b));
  if (inTauri()) aiCancel(id).catch(report);
}

/** Shows a saved answer (from Recent asks) at the bottom of the active tab. */
export async function openAsk(askId: string) {
  if (!inTauri()) return;
  const ask = await askGet(askId).catch(report);
  if (!ask) return;
  const { activeTabId } = useTerminal.getState();
  addBlock(activeTabId, {
    kind: "ai",
    id: crypto.randomUUID(),
    question: ask.question,
    answer: ask.answer,
    status: "done",
    model: ask.model,
    contextLabel: ask.contextLabel ?? undefined,
  });
}

/** Removes a saved answer from Recent asks. Answers already shown in tabs stay. */
export async function deleteAsk(id: string) {
  if (inTauri()) await askDelete(id);
  useTerminal.setState((s) => ({ recentAsks: s.recentAsks.filter((a) => a.id !== id) }));
  // Show the next older one in its place.
  if (inTauri()) {
    const asks = await asksRecent(RECENT_ASKS);
    useTerminal.setState({ recentAsks: asks.map(toItem) });
  }
}

export async function clearAsks() {
  if (inTauri()) await asksClear();
  useTerminal.setState({ recentAsks: [] });
}

/** Loads command history, recent asks and AI settings from the backend. */
export function loadSaved() {
  if (!inTauri()) return;
  historyLoad(1000)
    .then((history) => useTerminal.setState({ history }))
    .catch(report);
  asksRecent(RECENT_ASKS)
    .then((asks) => useTerminal.setState({ recentAsks: asks.map(toItem) }))
    .catch(report);
  refreshSettings();
}

/**
 * Whether the chosen provider can answer: it has an API key, or needs none
 * (Ollama, and OpenAI-compatible servers other than OpenAI's own, which often don't).
 */
export function aiUsable(): boolean {
  const { ai } = useTerminal.getState();
  if (!ai) return false;
  const { provider } = ai.settings;
  const needsKey =
    provider === "claude" ||
    (provider === "openai" && ai.settings.openai.baseUrl.includes("api.openai.com"));
  return !needsKey || !!ai.keys[provider];
}

export function refreshSettings() {
  return aiSettingsGet()
    .then((ai) => useTerminal.getState().setAi(ai))
    .catch(report);
}

/** Saves changed AI settings; rejects with the backend's message. */
export async function updateAiSettings(patch: Partial<AiSettings>) {
  const { ai, setAi } = useTerminal.getState();
  if (!ai) return;
  const settings = { ...ai.settings, ...patch };
  if (inTauri()) await aiSettingsSet(settings);
  setAi({ ...ai, settings });
}
