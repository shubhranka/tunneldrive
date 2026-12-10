// Suggested fixes for failed commands: asking the AI, applying the edits and
// rerunning.
import { buildContext } from "../lib/aiContext";
import { aiCancel, aiFix, fixApply, fixUndo, inTauri, type FixEvent } from "../lib/ipc";
import { plainOutput } from "../lib/output";
import { mockFix } from "../mocks/session";
import { lastCommand } from "../state/blocks";
import { useTerminal } from "../state/terminal";
import type { Block, FixState } from "../types";
import { aiUsable, askAi } from "./ai";
import { runCommand } from "./sessions";

/** Wait after a failure, so a burst of failures only asks about the last one. */
const AUTO_DELAY_MS = 600;
const MENTIONS_CHARS = 20000;
/** Ctrl-C, kill, terminate and stop: the user ended it, nothing to fix. */
const SIGNAL_EXITS = new Set([130, 137, 143, 146, 148]);

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function report(error: unknown) {
  console.error("[TunnelDrive]", error);
}

const requestId = (blockId: string) => `fix-${blockId}`;

function findBlock(tabId: string, blockId: string): Block | undefined {
  const tab = useTerminal.getState().tabs.find((t) => t.id === tabId);
  const block = tab?.blocks.find((b) => b.id === blockId);
  return block?.kind === "command" ? block : undefined;
}

function setFix(
  tabId: string,
  blockId: string,
  fn: (fix: FixState | undefined) => FixState | undefined,
) {
  useTerminal.getState().updateTab(tabId, (t) => ({
    ...t,
    blocks: t.blocks.map((b) =>
      b.id === blockId && b.kind === "command" ? { ...b, fix: fn(b.fix) } : b,
    ),
  }));
}

/** Changes a ready fix; ignored once it was dismissed or replaced. */
function updateReady(
  tabId: string,
  blockId: string,
  patch: Partial<Extract<FixState, { status: "ready" }>>,
) {
  setFix(tabId, blockId, (f) => (f?.status === "ready" ? { ...f, ...patch } : f));
}

function onEvent(tabId: string, blockId: string, event: FixEvent) {
  if (findBlock(tabId, blockId)?.fix?.status !== "loading") return; // dismissed
  if (event.type === "done") setFix(tabId, blockId, () => ({ status: "ready", fix: event.fix }));
  if (event.type === "error")
    setFix(tabId, blockId, () => ({ status: "error", message: event.message }));
}

/** Asks the AI how to fix a failed command; the answer shows in the block. */
export function suggestFix(tabId: string, blockId: string) {
  const tab = useTerminal.getState().tabs.find((t) => t.id === tabId);
  const block = findBlock(tabId, blockId);
  if (!tab || !block) return;
  setFix(tabId, blockId, () => ({ status: "loading" }));

  if (!inTauri()) {
    setTimeout(() => onEvent(tabId, blockId, { type: "done", fix: mockFix }), 800);
    return;
  }
  const cwd = block.cwdPath ?? tab.cwd;
  if (!cwd) {
    setFix(tabId, blockId, () => ({
      status: "error",
      message: "The shell didn't report which folder this command ran in.",
    }));
    return;
  }
  const output = plainOutput(block.output);
  aiFix(
    {
      id: requestId(blockId),
      context: buildContext(tab, blockId).context,
      mentions: `${block.command}\n${output.slice(-MENTIONS_CHARS)}`,
      cwd,
      shell: tab.shell === "other" ? undefined : tab.shell,
    },
    (e) => onEvent(tabId, blockId, e),
  ).catch((error) => onEvent(tabId, blockId, { type: "error", message: String(error) }));
}

function canAutoFix(block: Block): boolean {
  const { ai } = useTerminal.getState();
  // Without a key every failure would just say "add your key".
  if (!ai?.settings.autoFix || ai.settings.manualOnly || !aiUsable()) return false;
  return (
    // An agent handles its own failures.
    !block.source?.startsWith("agent:") &&
    block.exitCode !== null &&
    block.exitCode !== 0 &&
    !SIGNAL_EXITS.has(block.exitCode) &&
    !block.fix &&
    plainOutput(block.output).trim() !== ""
  );
}

/** Called when a command fails; suggests a fix after a short pause if settings allow. */
export function scheduleAutoFix(tabId: string, blockId: string) {
  clearTimeout(timers.get(tabId));
  timers.set(
    tabId,
    setTimeout(() => {
      timers.delete(tabId);
      const tab = useTerminal.getState().tabs.find((t) => t.id === tabId);
      const block = findBlock(tabId, blockId);
      // Skip it if another command has started since.
      if (tab && block && lastCommand(tab) === block && canAutoFix(block)) {
        suggestFix(tabId, blockId);
      }
    }, AUTO_DELAY_MS),
  );
}

function cancel(blockId: string) {
  if (inTauri()) aiCancel(requestId(blockId)).catch(report);
}

export function dismissFix(tabId: string, blockId: string) {
  if (findBlock(tabId, blockId)?.fix?.status === "loading") cancel(blockId);
  useTerminal.getState().dismissFix(blockId);
}

/** Stops pending and in-flight fixes for a tab that is closing. */
export function cancelTabFixes(tabId: string) {
  clearTimeout(timers.get(tabId));
  timers.delete(tabId);
  const tab = useTerminal.getState().tabs.find((t) => t.id === tabId);
  tab?.blocks.forEach((b) => b.kind === "command" && b.fix?.status === "loading" && cancel(b.id));
}

/** Writes the fix's edits (if any), then runs its command. */
export async function applyFix(tabId: string, blockId: string) {
  const tab = useTerminal.getState().tabs.find((t) => t.id === tabId);
  const block = findBlock(tabId, blockId);
  const state = block?.fix;
  if (!block || state?.status !== "ready" || state.applying) return;
  const { fix } = state;
  const command = fix.command ?? block.command;

  if (fix.edits.length && !state.backup) {
    updateReady(tabId, blockId, { applying: true, applyError: undefined });
    try {
      const backup = inTauri()
        ? await fixApply(block.cwdPath ?? tab?.cwd ?? "", fix.edits)
        : "preview";
      updateReady(tabId, blockId, { applying: false, backup });
    } catch (error) {
      updateReady(tabId, blockId, { applying: false, applyError: String(error) });
      return;
    }
  }
  runCommand(tabId, command);
}

export async function undoFix(tabId: string, blockId: string) {
  const state = findBlock(tabId, blockId)?.fix;
  if (state?.status !== "ready" || !state.backup) return;
  try {
    if (inTauri()) await fixUndo(state.backup);
    updateReady(tabId, blockId, { backup: undefined, applyError: undefined });
  } catch (error) {
    updateReady(tabId, blockId, { applyError: String(error) });
  }
}

/** Streams a longer explanation of the failure as an AI answer. */
export function explainFailure(tabId: string, blockId: string) {
  const block = findBlock(tabId, blockId);
  if (block) askAi(tabId, `Why did \`${block.command}\` fail?`, blockId);
}
