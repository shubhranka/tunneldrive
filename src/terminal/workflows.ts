// Saved workflows: loading, editing, and running their commands one by one.
import { inTauri, workflowDelete, workflowSave, workflowsList } from "../lib/ipc";
import { fillWorkflow, workflowParams } from "../lib/workflow";
import { lastCommand } from "../state/blocks";
import { selectActiveTab, useTerminal } from "../state/terminal";
import type { Workflow } from "../types";
import { runCommand } from "./sessions";

function report(error: unknown) {
  console.error("[TunnelDrive]", error);
}

/** Commands still to run per tab. `started`: one of them has been sent. */
const queues = new Map<string, { commands: string[]; started: boolean }>();
/** Placeholder values from each workflow's last run, offered again next time. */
const lastValues = new Map<string, Record<string, string>>();

export function lastWorkflowValues(id: string): Record<string, string> {
  return lastValues.get(id) ?? {};
}

export function loadWorkflows() {
  if (!inTauri()) return;
  workflowsList()
    .then((workflows) => useTerminal.setState({ workflows }))
    .catch(report);
}

/** Saves a new or edited workflow; rejects with a message when the backend refuses it. */
export async function saveWorkflow(workflow: Workflow) {
  if (inTauri()) await workflowSave(workflow);
  useTerminal.setState((s) => ({
    workflows: [...s.workflows.filter((w) => w.id !== workflow.id), workflow].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    ),
  }));
}

export async function deleteWorkflow(id: string) {
  if (inTauri()) await workflowDelete(id);
  useTerminal.setState((s) => ({ workflows: s.workflows.filter((w) => w.id !== id) }));
}

/** Opens the editor for a new workflow, prefilled with `commands`. */
export function newWorkflow(commands: string[] = []) {
  useTerminal.getState().setEditingWorkflow({ id: crypto.randomUUID(), name: "", commands });
}

/** Saves the selected blocks' commands (in tab order) as a new workflow. */
export function saveSelectionAsWorkflow() {
  const state = useTerminal.getState();
  const selected = new Set(state.selectedBlocks);
  const commands = selectActiveTab(state).blocks.flatMap((b) =>
    b.kind === "command" && selected.has(b.id) ? [b.command] : [],
  );
  state.clearSelection();
  newWorkflow(commands);
}

/** Runs a workflow, asking for its placeholder values first when it has any. */
export function startWorkflow(workflow: Workflow) {
  if (workflowParams(workflow.commands).length > 0) {
    useTerminal.getState().setWorkflowToRun(workflow);
  } else {
    runWorkflow(workflow.commands);
  }
}

export function runWorkflowWith(workflow: Workflow, values: Record<string, string>) {
  useTerminal.getState().setWorkflowToRun(null);
  lastValues.set(workflow.id, values);
  runWorkflow(fillWorkflow(workflow.commands, values));
}

/**
 * Runs commands in the active tab, each after the previous one succeeds. A busy
 * tab is left alone: the commands run in a new tab once its shell is ready.
 */
export function runWorkflow(commands: string[]) {
  if (commands.length === 0) return;
  const state = useTerminal.getState();
  const tab = selectActiveTab(state);
  if (tab.status === "ready") {
    const [first, ...rest] = commands;
    if (rest.length > 0) queues.set(tab.id, { commands: rest, started: true });
    runCommand(tab.id, first);
  } else {
    state.addTab(tab.cwd);
    queues.set(useTerminal.getState().activeTabId, { commands, started: false });
  }
}

/** Called at each prompt: sends the next command if the last one succeeded. */
export function continueWorkflow(tabId: string) {
  const queue = queues.get(tabId);
  if (!queue) return;
  const tab = useTerminal.getState().tabs.find((t) => t.id === tabId);
  if (!tab || (queue.started && lastCommand(tab)?.exitCode !== 0)) {
    queues.delete(tabId);
    return;
  }
  const [next, ...rest] = queue.commands;
  if (rest.length > 0) queues.set(tabId, { commands: rest, started: true });
  else queues.delete(tabId);
  runCommand(tabId, next);
}

export function cancelWorkflow(tabId: string) {
  queues.delete(tabId);
}
