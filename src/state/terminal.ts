import { create } from "zustand";
import { inTauri, type SettingsView } from "../lib/ipc";
import {
  mockInput,
  mockRecentAsks,
  mockSettings,
  mockSuggestion,
  mockTabs,
  mockWorkflows,
} from "../mocks/session";
import type { InputMode, SidebarItem, Tab } from "../types";

export const ACCENTS = ["#7AA2F7", "#A3E635", "#F2A33A", "#C4A1FF"] as const;

type TerminalState = {
  tabs: Tab[];
  activeTabId: string;
  workflows: SidebarItem[];
  recentAsks: SidebarItem[];
  mode: InputMode;
  input: string;
  /** Ghost-text continuation of `input`; empty when there is none. */
  suggestion: string;
  /** Commands run this session, oldest first. */
  history: string[];
  /** Position while browsing history with ↑/↓; null when not browsing. */
  historyIndex: number | null;
  accent: string;
  /** Command block the next question is about (⌘I); null when none. */
  attachment: string | null;
  /** Loaded from the backend; null until then. */
  ai: SettingsView | null;
  settingsOpen: boolean;

  setActiveTab: (id: string) => void;
  addTab: () => void;
  /** Removes a tab; the last one is replaced with a fresh tab. Use closeSession to also end its shell. */
  removeTab: (id: string) => void;
  updateTab: (id: string, fn: (tab: Tab) => Tab) => void;
  setMode: (mode: InputMode) => void;
  setInput: (input: string) => void;
  acceptSuggestion: () => void;
  dismissSuggestion: () => void;
  pushHistory: (command: string) => void;
  historyPrev: () => void;
  historyNext: () => void;
  dismissFix: (blockId: string) => void;
  setAttachment: (blockId: string | null) => void;
  setAi: (ai: SettingsView) => void;
  setSettingsOpen: (open: boolean) => void;
};

export function newTab(): Tab {
  return { id: crypto.randomUUID(), title: "", blocks: [], status: "starting", altScreen: false };
}

// Outside the desktop app (plain browser, tests) the UI shows the design mockup's data.
const live = inTauri();
const firstTabs = live ? [newTab()] : mockTabs;

export const useTerminal = create<TerminalState>((set) => ({
  tabs: firstTabs,
  activeTabId: firstTabs[0].id,
  workflows: live ? [] : mockWorkflows,
  recentAsks: live ? [] : mockRecentAsks,
  mode: "cmd",
  input: live ? "" : mockInput,
  suggestion: live ? "" : mockSuggestion,
  history: [],
  historyIndex: null,
  accent: ACCENTS[0],
  attachment: null,
  ai: live ? null : mockSettings,
  settingsOpen: false,

  setActiveTab: (id) => set({ activeTabId: id, attachment: null }),
  addTab: () =>
    set((s) => {
      const tab = newTab();
      return { tabs: [...s.tabs, tab], activeTabId: tab.id };
    }),
  removeTab: (id) =>
    set((s) => {
      const i = s.tabs.findIndex((t) => t.id === id);
      if (i === -1) return {};
      let tabs = s.tabs.filter((t) => t.id !== id);
      if (tabs.length === 0) tabs = [newTab()];
      const activeTabId =
        s.activeTabId === id ? tabs[Math.min(i, tabs.length - 1)].id : s.activeTabId;
      return { tabs, activeTabId, attachment: activeTabId === s.activeTabId ? s.attachment : null };
    }),
  updateTab: (id, fn) => set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? fn(t) : t)) })),
  setMode: (mode) => set({ mode }),
  // Any edit invalidates the suggestion; terminal/suggest.ts looks for a new one.
  setInput: (input) => set({ input, suggestion: "", historyIndex: null }),
  acceptSuggestion: () => set((s) => ({ input: s.input + s.suggestion, suggestion: "" })),
  dismissSuggestion: () => set({ suggestion: "" }),
  pushHistory: (command) =>
    set((s) => ({
      history: s.history[s.history.length - 1] === command ? s.history : [...s.history, command],
      historyIndex: null,
    })),
  historyPrev: () =>
    set((s) => {
      if (s.history.length === 0) return {};
      const i = s.historyIndex === null ? s.history.length - 1 : Math.max(0, s.historyIndex - 1);
      return { historyIndex: i, input: s.history[i], suggestion: "" };
    }),
  historyNext: () =>
    set((s) => {
      if (s.historyIndex === null) return {};
      const i = s.historyIndex + 1;
      return i >= s.history.length
        ? { historyIndex: null, input: "" }
        : { historyIndex: i, input: s.history[i] };
    }),
  dismissFix: (blockId) =>
    set((s) => ({
      tabs: s.tabs.map((t) => ({
        ...t,
        blocks: t.blocks.map((b) =>
          b.id === blockId && b.kind === "command" ? { ...b, fix: undefined } : b,
        ),
      })),
    })),
  setAttachment: (attachment) => set({ attachment }),
  setAi: (ai) => set({ ai }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
}));

export const selectActiveTab = (s: TerminalState) =>
  s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0];

export function tabLabel(tab: Tab): string {
  if (tab.title) return tab.title;
  const cwd = tab.context?.cwd;
  if (!cwd) return "shell";
  return cwd === "~" || cwd === "/" ? cwd : (cwd.split("/").pop() ?? cwd);
}
