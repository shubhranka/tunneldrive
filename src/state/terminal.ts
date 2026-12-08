import { create } from "zustand";
import { inTauri } from "../lib/ipc";
import {
  mockInput,
  mockRecentAsks,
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
  aiModel: string;

  setActiveTab: (id: string) => void;
  addTab: () => void;
  updateTab: (id: string, fn: (tab: Tab) => Tab) => void;
  setMode: (mode: InputMode) => void;
  setInput: (input: string) => void;
  acceptSuggestion: () => void;
  dismissSuggestion: () => void;
  pushHistory: (command: string) => void;
  historyPrev: () => void;
  historyNext: () => void;
  dismissFix: (blockId: string) => void;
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
  aiModel: "Auto",

  setActiveTab: (id) => set({ activeTabId: id }),
  addTab: () =>
    set((s) => {
      const tab = newTab();
      return { tabs: [...s.tabs, tab], activeTabId: tab.id };
    }),
  updateTab: (id, fn) => set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? fn(t) : t)) })),
  setMode: (mode) => set({ mode }),
  // Until autosuggest lands (Phase 4) any edit invalidates the suggestion.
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
        blocks: t.blocks.map((b) => (b.id === blockId ? { ...b, fix: undefined } : b)),
      })),
    })),
}));

export const selectActiveTab = (s: TerminalState) =>
  s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0];

export function tabLabel(tab: Tab): string {
  if (tab.title) return tab.title;
  const cwd = tab.context?.cwd;
  if (!cwd) return "shell";
  return cwd === "~" || cwd === "/" ? cwd : (cwd.split("/").pop() ?? cwd);
}
