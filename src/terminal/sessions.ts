// Connects tabs in the store to PTY sessions in the Rust backend.
import {
  historyAdd,
  inTauri,
  ptyEndInput,
  ptyKill,
  ptyResize,
  ptySpawn,
  ptyTerminate,
  ptyWrite,
  shellContext,
  type PtyEvent,
} from "../lib/ipc";
import { applyPtyEvents, lastCommand } from "../state/blocks";
import { useTerminal } from "../state/terminal";
import { agentPrompted, stopTabAgents } from "./agent";
import { cancelAsk } from "./ai";
import { cancelTabFixes, scheduleAutoFix } from "./fix";
import { cancelWorkflow, continueWorkflow } from "./workflows";
import type { Tab } from "../types";

// Running shells call back into this module and the reducer it uses, so a hot
// update would leave them on the old code. Reload the page instead (dev only).
import.meta.hot?.accept(() => location.reload());

const started = new Set<string>();
const contextRequests = new Map<string, number>();
let size = { cols: 100, rows: 30 };

const getTab = (id: string) => useTerminal.getState().tabs.find((t) => t.id === id);
const updateTab = (id: string, fn: (tab: Tab) => Tab) => useTerminal.getState().updateTab(id, fn);

function report(error: unknown) {
  console.error("[TunnelDrive]", error);
}

// --- Full-screen programs -------------------------------------------------

const ALT_BUFFER_LIMIT = 2 * 1024 * 1024;
type AltSink = { buffer: string[]; size: number; write?: (data: string) => void };
const altSinks = new Map<string, AltSink>();

function altSink(tabId: string): AltSink {
  let sink = altSinks.get(tabId);
  if (!sink) altSinks.set(tabId, (sink = { buffer: [], size: 0 }));
  return sink;
}

function pushAlt(tabId: string, data: string) {
  const sink = altSink(tabId);
  if (sink.write) return sink.write(data);
  // Nobody is watching (background tab): keep the tail. The program redraws
  // when the terminal is attached and resized.
  sink.buffer.push(data);
  sink.size += data.length;
  while (sink.size > ALT_BUFFER_LIMIT && sink.buffer.length > 1) {
    sink.size -= sink.buffer.shift()!.length;
  }
}

/** Streams a tab's full-screen output into `write`, starting with anything buffered. */
export function attachAltScreen(tabId: string, write: (data: string) => void): () => void {
  const sink = altSink(tabId);
  sink.buffer.forEach(write);
  sink.buffer = [];
  sink.size = 0;
  sink.write = write;
  return () => {
    if (sink.write === write) sink.write = undefined;
  };
}

// --- Session lifecycle ------------------------------------------------------

function onEvents(tabId: string, events: PtyEvent[]) {
  const tab = getTab(tabId);
  if (!tab) return;
  const wasAlt = tab.altScreen;
  const before = lastCommand(tab);
  const result = applyPtyEvents(tab, events, Date.now(), () => crypto.randomUUID());
  updateTab(tabId, () => result.tab);

  const after = lastCommand(result.tab);
  const justFinished =
    after && after.exitCode !== null && (before?.id !== after.id || before.exitCode === null);
  if (justFinished && after.exitCode !== 0) scheduleAutoFix(tabId, after.id);

  if (result.altData) pushAlt(tabId, result.altData);
  if (wasAlt && !result.tab.altScreen) {
    altSinks.delete(tabId);
    // Give the shell back the block-sized terminal.
    ptyResize(tabId, size.cols, size.rows).catch(report);
  }
  if (result.prompted && result.tab.cwd) refreshContext(tabId, result.tab.cwd);
  if (result.prompted) {
    continueWorkflow(tabId);
    agentPrompted(tabId);
  }
  if (result.tab.status === "exited") {
    started.delete(tabId);
    cancelWorkflow(tabId);
    stopTabAgents(tabId);
  }
}

function refreshContext(tabId: string, cwd: string) {
  const seq = (contextRequests.get(tabId) ?? 0) + 1;
  contextRequests.set(tabId, seq);
  shellContext(tabId, cwd)
    .then((context) => {
      if (contextRequests.get(tabId) === seq) updateTab(tabId, (t) => ({ ...t, context }));
    })
    .catch(report);
}

/** Starts the shell for a tab once; safe to call repeatedly. */
export function startSession(tabId: string) {
  if (!inTauri() || started.has(tabId)) return;
  started.add(tabId);
  const cwd = getTab(tabId)?.startCwd;
  ptySpawn(tabId, size.cols, size.rows, cwd, (events) => onEvents(tabId, events))
    .then((shell) => updateTab(tabId, (t) => ({ ...t, shell })))
    .catch((error) => {
      report(error);
      started.delete(tabId);
      updateTab(tabId, (t) => ({ ...t, status: "exited" }));
    });
}

export function restartSession(tabId: string) {
  updateTab(tabId, (t) => ({ ...t, status: "starting", altScreen: false }));
  startSession(tabId);
}

/** Closes a tab and ends its shell. */
export function closeSession(tabId: string) {
  const tab = getTab(tabId);
  tab?.blocks.forEach((b) => b.kind === "ai" && b.status === "streaming" && cancelAsk(tabId, b.id));
  cancelTabFixes(tabId);
  cancelWorkflow(tabId);
  stopTabAgents(tabId);
  if (started.has(tabId)) ptyKill(tabId).catch(report);
  started.delete(tabId);
  altSinks.delete(tabId);
  contextRequests.delete(tabId);
  useTerminal.getState().removeTab(tabId);
}

// --- Input ------------------------------------------------------------------

export function sendInput(tabId: string, data: string) {
  if (!inTauri()) return;
  ptyWrite(tabId, data).catch(report);
}

/** How long a command gets to react to Ctrl-C, and then to Ctrl-D. */
const STOP_STEP_MS = 1000;
const stopping = new Set<string>();

/**
 * Stops the running command: Ctrl-C, then Ctrl-D if it's a shell or REPL that
 * only cleared its line. If neither works the block is marked stuck, and
 * stopping it again kills the program.
 */
export function stopCommand(tabId: string, blockId: string) {
  const running = () => {
    const tab = getTab(tabId);
    const block = tab && lastCommand(tab);
    return tab?.status === "running" && block?.id === blockId ? block : undefined;
  };
  const block = running();
  if (!block || !inTauri()) return;
  if (block.stuck) {
    ptyTerminate(tabId).catch(report);
    return;
  }
  sendInput(tabId, "\x03");
  if (stopping.has(blockId)) return;
  stopping.add(blockId);
  setTimeout(() => {
    if (running()) ptyEndInput(tabId).catch(report);
    setTimeout(() => {
      stopping.delete(blockId);
      if (!running()) return;
      updateTab(tabId, (t) => ({
        ...t,
        blocks: t.blocks.map((b) =>
          b.kind === "command" && b.id === blockId ? { ...b, stuck: true } : b,
        ),
      }));
    }, STOP_STEP_MS);
  }, STOP_STEP_MS);
}

/** Runs a command at the prompt. `source` tags the block it creates (see Block.source). */
export function runCommand(tabId: string, command: string, source?: string) {
  const tab = getTab(tabId);
  if (!tab || tab.status !== "ready") return;
  useTerminal.getState().pushHistory(command);
  if (inTauri()) historyAdd(command).catch(report);
  updateTab(tabId, (t) => ({ ...t, pendingCommand: command, pendingSource: source }));
  // Bracketed paste makes zsh and fish insert the text literally, so tabs and
  // newlines don't trigger completion or run early. bash 3.2 lacks it.
  const literal = tab.shell === "zsh" || tab.shell === "fish";
  sendInput(tabId, (literal ? `\x1b[200~${command}\x1b[201~` : command) + "\r");
}

// --- Size -------------------------------------------------------------------

export function resizeSession(tabId: string, cols: number, rows: number) {
  if (!inTauri() || !started.has(tabId)) return;
  ptyResize(tabId, cols, rows).catch(report);
}

/** The shells' terminal size, which block output is laid out at. */
export function terminalSize(): { cols: number; rows: number } {
  return size;
}

/** Sets the size of the block area; applies to every shell not in full-screen mode. */
export function setTerminalSize(cols: number, rows: number) {
  if (cols === size.cols && rows === size.rows) return;
  size = { cols, rows };
  for (const tab of useTerminal.getState().tabs) {
    if (!tab.altScreen) resizeSession(tab.id, cols, rows);
  }
}
