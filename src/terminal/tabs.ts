// Restores the tabs from the last run, with their history, and saves them as they change.
import { inTauri, tabsLoad, tabsSave, type SavedTabs } from "../lib/ipc";
import { appendCapped } from "../lib/output";
import { newTab, useTerminal } from "../state/terminal";
import type { AiBlock, Block, Tab } from "../types";

const SAVE_DELAY_MS = 500;
/** Newest blocks kept per tab. */
export const SAVED_BLOCKS = 50;
/** Output kept per saved block, in characters. */
export const SAVED_OUTPUT_LIMIT = 32 * 1024;

type SavedBlock = Block | AiBlock;

let restoring = false;

function report(error: unknown) {
  console.error("[TunnelDrive]", error);
}

function isSavedTabs(value: unknown): value is SavedTabs {
  const v = value as SavedTabs | null;
  return (
    typeof v?.active === "number" &&
    Array.isArray(v.tabs) &&
    v.tabs.length > 0 &&
    v.tabs.every(
      (t) => typeof t?.title === "string" && (t.cwd === undefined || typeof t.cwd === "string"),
    )
  );
}

function isSavedBlock(value: unknown): value is SavedBlock {
  const b = value as SavedBlock | null;
  if (typeof b?.id !== "string") return false;
  if (b.kind === "command")
    return typeof b.command === "string" && typeof b.output === "string" && b.exitCode !== null;
  return b.kind === "ai" && typeof b.question === "string" && typeof b.answer === "string";
}

/** Finished commands and AI answers; running ones, agent steps and fix cards aren't kept. */
function savedBlocks(tab: Tab): SavedBlock[] {
  const kept: SavedBlock[] = [];
  for (const b of tab.blocks) {
    if (b.kind === "command" && b.exitCode !== null) kept.push(b);
    else if (b.kind === "ai" && b.status !== "streaming") kept.push(b);
  }
  return kept.slice(-SAVED_BLOCKS);
}

function trimBlock(b: SavedBlock): SavedBlock {
  if (b.kind === "ai") return b;
  const { output, truncated } = appendCapped("", b.output, SAVED_OUTPUT_LIMIT);
  return { ...b, fix: undefined, output, truncated: b.truncated || truncated || undefined };
}

export function snapshot(tabs: Tab[], activeTabId: string): SavedTabs {
  return {
    tabs: tabs.map((t) => ({
      title: t.title,
      cwd: t.cwd ?? t.startCwd,
      blocks: savedBlocks(t).map(trimBlock),
    })),
    active: Math.max(
      0,
      tabs.findIndex((t) => t.id === activeTabId),
    ),
  };
}

/** Changes whenever the snapshot would; cheap enough to compute on every output chunk. */
function snapshotKey(tabs: Tab[], activeTabId: string): string {
  return JSON.stringify([
    activeTabId,
    tabs.map((t) => [t.title, t.cwd ?? t.startCwd, savedBlocks(t).map((b) => b.id)]),
  ]);
}

/** A tab rebuilt from its saved form; malformed blocks are skipped. */
export function restoredTab(saved: SavedTabs["tabs"][number]): Tab {
  const tab = newTab(saved.cwd, saved.title);
  const blocks = Array.isArray(saved.blocks) ? saved.blocks.filter(isSavedBlock) : [];
  return { ...tab, blocks };
}

/** Replaces the first tab with the saved ones, then keeps the saved list current. */
export function restoreTabs() {
  if (!inTauri() || restoring) return;
  restoring = true;
  tabsLoad()
    .then((saved) => {
      if (!isSavedTabs(saved)) return;
      const tabs = saved.tabs.map(restoredTab);
      useTerminal.setState({ tabs, activeTabId: (tabs[saved.active] ?? tabs[0]).id });
    })
    .catch(report)
    .finally(() => {
      useTerminal.setState({ tabsLoaded: true });
      persistTabs();
    });
}

// Tabs change with every bit of output, so only a changed snapshot schedules a save.
function persistTabs() {
  let savedKey = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const currentKey = () => {
    const { tabs, activeTabId } = useTerminal.getState();
    return snapshotKey(tabs, activeTabId);
  };
  const save = () => {
    const { tabs, activeTabId } = useTerminal.getState();
    const key = snapshotKey(tabs, activeTabId);
    if (key === savedKey) return;
    savedKey = key;
    tabsSave(snapshot(tabs, activeTabId)).catch(report);
  };
  save();
  useTerminal.subscribe((s, prev) => {
    if (s.tabs === prev.tabs && s.activeTabId === prev.activeTabId) return;
    if (timer !== undefined || currentKey() === savedKey) return;
    timer = setTimeout(() => {
      timer = undefined;
      save();
    }, SAVE_DELAY_MS);
  });
}
