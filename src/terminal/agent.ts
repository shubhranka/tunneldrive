// Agent tasks: the model proposes one step at a time (a command or file edits),
// the user approves it (or auto-run does, for safe steps), and its result goes
// back to the model until it says it's done.
import {
  MAX_STEPS,
  SKIPPED,
  commandResult,
  editResult,
  stepMessage,
  taskMessage,
} from "../lib/agent";
import { buildContext } from "../lib/aiContext";
import {
  aiAgent,
  aiCancel,
  fixApply,
  fixUndo,
  inTauri,
  type AgentEvent,
  type AgentStepResult,
  type ChatMessage,
} from "../lib/ipc";
import { isRisky } from "../lib/risk";
import { useTerminal } from "../state/terminal";
import type { AgentBlock, AgentRun, Tab } from "../types";
import { runCommand } from "./sessions";

/** The conversation with the model, per run. */
const transcripts = new Map<string, ChatMessage[]>();

const requestId = (stepId: string) => `agent-${stepId}`;
/** Tags the command block a step runs (see Block.source). */
export const agentSource = (stepId: string) => `agent:${stepId}`;

function report(error: unknown) {
  console.error("[TunnelDrive]", error);
}

const getRun = (runId: string): AgentRun | undefined => useTerminal.getState().agentRuns[runId];
const getTab = (id: string): Tab | undefined =>
  useTerminal.getState().tabs.find((t) => t.id === id);

function setRun(runId: string, patch: Partial<AgentRun>) {
  useTerminal.setState((s) => {
    const run = s.agentRuns[runId];
    return run ? { agentRuns: { ...s.agentRuns, [runId]: { ...run, ...patch } } } : {};
  });
}

function findStep(stepId: string): { tab: Tab; step: AgentBlock } | undefined {
  for (const tab of useTerminal.getState().tabs) {
    const step = tab.blocks.find((b) => b.id === stepId);
    if (step?.kind === "agent") return { tab, step };
  }
}

function updateStep(stepId: string, patch: Partial<AgentBlock>) {
  const found = findStep(stepId);
  if (!found) return;
  useTerminal.getState().updateTab(found.tab.id, (t) => ({
    ...t,
    blocks: t.blocks.map((b) => (b.id === stepId && b.kind === "agent" ? { ...b, ...patch } : b)),
  }));
}

function addStep(tabId: string, step: AgentBlock) {
  useTerminal.getState().updateTab(tabId, (t) => ({ ...t, blocks: [...t.blocks, step] }));
}

function record(runId: string, message: ChatMessage) {
  transcripts.get(runId)?.push(message);
}

type AgentStart = {
  /** Command block the task is about (⌘I). */
  attachedId?: string | null;
  /** An AI answer to the same request, handed over with "Do it for me". */
  answer?: string;
};

/** Starts an agent task in a tab. */
export function startAgent(tabId: string, task: string, from: AgentStart = {}) {
  const tab = getTab(tabId);
  if (!tab) return;
  const run: AgentRun = {
    id: crypto.randomUUID(),
    tabId,
    task,
    autoRun: false,
    status: "working",
    steps: 0,
  };
  useTerminal.setState((s) => ({ agentRuns: { ...s.agentRuns, [run.id]: run } }));
  const { context } = buildContext(tab, from.attachedId);
  transcripts.set(run.id, [taskMessage(context, task, from.answer)]);
  nextStep(run.id, task);
}

function nextStep(runId: string, task?: string) {
  const run = getRun(runId);
  if (!run || run.status !== "working") return;
  const id = crypto.randomUUID();
  if (run.steps >= MAX_STEPS) {
    addStep(run.tabId, {
      kind: "agent",
      id,
      runId,
      status: "stopped",
      error: `Stopped after ${MAX_STEPS} steps. Start a new task to keep going.`,
    });
    setRun(runId, { status: "stopped" });
    return;
  }
  setRun(runId, { steps: run.steps + 1 });
  addStep(run.tabId, { kind: "agent", id, runId, task, status: "thinking" });
  ask(runId, id);
}

function ask(runId: string, stepId: string) {
  const run = getRun(runId);
  const tab = run && getTab(run.tabId);
  if (!run || !tab) return;
  const messages = transcripts.get(runId) ?? [];
  const onEvent = (e: AgentEvent) => onAgentEvent(runId, stepId, e);
  if (!inTauri()) return mockStep(messages, onEvent);
  aiAgent(
    {
      id: requestId(stepId),
      messages: [...messages],
      cwd: tab.cwd,
      shell: tab.shell === "other" ? undefined : tab.shell,
    },
    onEvent,
  ).catch((error) => onEvent({ type: "error", message: String(error) }));
}

function onAgentEvent(runId: string, stepId: string, event: AgentEvent) {
  if (findStep(stepId)?.step.status !== "thinking") return; // stopped meanwhile
  if (event.type === "started") return;
  if (event.type === "error") {
    updateStep(stepId, { status: "error", error: event.message });
    return;
  }
  const { thought, action } = event.step;
  record(runId, stepMessage(event.step));
  if (action.type === "done") {
    updateStep(stepId, { thought, action, status: "done" });
    setRun(runId, { status: "finished" });
  } else if (action.type === "edit" && action.edits.length === 0) {
    // The edits don't match the files; let the model look again.
    updateStep(stepId, { thought, action, status: "error", error: action.note ?? undefined });
    record(runId, editResult([], action.note ?? "they don't match the files"));
    nextStep(runId);
  } else {
    const risky = action.type === "run" && isRisky(action.command);
    updateStep(stepId, { thought, action, status: "pending", risky });
    if (getRun(runId)?.autoRun && !risky) approveStep(stepId);
  }
}

/** Runs the step's command or writes its edits. */
export function approveStep(stepId: string) {
  const found = findStep(stepId);
  if (!found || found.step.status !== "pending") return;
  const { tab, step } = found;
  const action = step.action;
  if (action?.type === "run") {
    if (tab.status !== "ready") return; // runs once approved again at a prompt
    updateStep(stepId, { status: "running" });
    runCommand(tab.id, action.command, agentSource(stepId));
  } else if (action?.type === "edit") {
    updateStep(stepId, { status: "running" });
    const paths = action.edits.map((e) => e.path);
    const write = inTauri() && tab.cwd ? fixApply(tab.cwd, action.edits) : Promise.resolve("");
    write
      .then((backup) => {
        updateStep(stepId, { status: "done", backup: backup || undefined });
        record(step.runId, editResult(paths));
      })
      .catch((error) => {
        updateStep(stepId, { status: "error", error: String(error) });
        record(step.runId, editResult(paths, String(error)));
      })
      .finally(() => nextStep(step.runId));
  }
}

export function skipStep(stepId: string) {
  const found = findStep(stepId);
  if (!found || found.step.status !== "pending") return;
  updateStep(stepId, { status: "skipped" });
  record(found.step.runId, SKIPPED);
  nextStep(found.step.runId);
}

/** Asks the model again after an error. */
export function retryStep(stepId: string) {
  const found = findStep(stepId);
  if (!found || found.step.status !== "error") return;
  updateStep(stepId, { status: "thinking", error: undefined });
  ask(found.step.runId, stepId);
}

/** Stops a task. A command that is already running keeps running; Ctrl-C stops it. */
export function stopAgent(runId: string) {
  const run = getRun(runId);
  if (!run || run.status !== "working") return;
  setRun(runId, { status: "stopped" });
  const tab = getTab(run.tabId);
  tab?.blocks.forEach((b) => {
    if (b.kind !== "agent" || b.runId !== runId) return;
    if (b.status === "thinking" && inTauri()) aiCancel(requestId(b.id)).catch(report);
    if (b.status === "thinking" || b.status === "pending" || b.status === "error") {
      updateStep(b.id, { status: "stopped" });
    }
  });
  transcripts.delete(runId);
}

export function stopTabAgents(tabId: string) {
  Object.values(useTerminal.getState().agentRuns)
    .filter((r) => r.tabId === tabId)
    .forEach((r) => stopAgent(r.id));
}

/** Turns auto-run on or off; turning it on runs a waiting safe step. */
export function setAutoRun(runId: string, autoRun: boolean) {
  setRun(runId, { autoRun });
  const tab = getTab(getRun(runId)?.tabId ?? "");
  const waiting = tab?.blocks.find(
    (b) => b.kind === "agent" && b.runId === runId && b.status === "pending" && !b.risky,
  );
  if (autoRun && waiting) approveStep(waiting.id);
}

/** Restores the files an agent step edited. */
export async function undoAgentEdit(stepId: string) {
  const backup = findStep(stepId)?.step.backup;
  if (!backup) return;
  await fixUndo(backup);
  updateStep(stepId, { backup: undefined, error: "Edits undone." });
}

/** Called at each prompt: hands a finished command's result to its task. */
export function agentPrompted(tabId: string) {
  const tab = getTab(tabId);
  if (!tab) return;
  for (const step of tab.blocks) {
    if (step.kind !== "agent" || step.status !== "running" || step.action?.type !== "run") continue;
    if (getRun(step.runId)?.status !== "working") continue;
    const block = tab.blocks.find((b) => b.kind === "command" && b.source === agentSource(step.id));
    if (block?.kind !== "command" || block.exitCode === null) continue;
    updateStep(step.id, { status: "done" });
    record(step.runId, commandResult(block, tab.cwd));
    nextStep(step.runId);
  }
  // A step that waited for the prompt can run now.
  for (const step of tab.blocks) {
    if (step.kind === "agent" && step.status === "pending" && !step.risky) {
      if (getRun(step.runId)?.autoRun) approveStep(step.id);
    }
  }
}

/** The browser preview has no model: look once, then finish. */
function mockStep(messages: ChatMessage[], onEvent: (e: AgentEvent) => void) {
  const step: AgentStepResult =
    messages.length === 1
      ? {
          thought: "Run the failing test to see the current error.",
          action: { type: "run", command: "npm test -- auth" },
        }
      : {
          thought: "",
          action: { type: "done", summary: "This preview has no model, so the task ends here." },
        };
  setTimeout(() => onEvent({ type: "done", step }), 400);
}
