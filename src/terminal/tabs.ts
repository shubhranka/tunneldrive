// Restores the tabs from the last run and saves them as they change.
import { inTauri, tabsLoad, tabsSave, type SavedTabs } from "../lib/ipc";
import { newTab, useTerminal } from "../state/terminal";
import type { Tab } from "../types";

const SAVE_DELAY_MS = 500;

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

export function snapshot(tabs: Tab[], activeTabId: string): SavedTabs {
  return {
    tabs: tabs.map((t) => ({ title: t.title, cwd: t.cwd ?? t.startCwd })),
    active: Math.max(
      0,
      tabs.findIndex((t) => t.id === activeTabId),
    ),
  };
}

/** Replaces the first tab with the saved ones, then keeps the saved list current. */
export function restoreTabs() {
  if (!inTauri() || restoring) return;
  restoring = true;
  tabsLoad()
    .then((saved) => {
      if (!isSavedTabs(saved)) return;
      const tabs = saved.tabs.map((t) => newTab(t.cwd, t.title));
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
  let saved = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const current = () => {
    const { tabs, activeTabId } = useTerminal.getState();
    return snapshot(tabs, activeTabId);
  };
  const save = () => {
    const next = current();
    const json = JSON.stringify(next);
    if (json === saved) return;
    saved = json;
    tabsSave(next).catch(report);
  };
  save();
  useTerminal.subscribe((s, prev) => {
    if (s.tabs === prev.tabs && s.activeTabId === prev.activeTabId) return;
    if (timer !== undefined || JSON.stringify(current()) === saved) return;
    timer = setTimeout(() => {
      timer = undefined;
      save();
    }, SAVE_DELAY_MS);
  });
}
