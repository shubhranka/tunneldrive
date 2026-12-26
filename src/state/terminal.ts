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
import type { AgentRun, InputMode, SidebarItem, Tab, Workflow } from "../types";

// From the logo design; the first is the default.
export const ACCENTS = ["#F2A33A", "#B4F05A", "#7AA2F7", "#F07AA8"] as const;

type TerminalState = {
  tabs: Tab[];
  activeTabId: string;
  workflows: Workflow[];
  recentAsks: SidebarItem[];
  mode: InputMode;
  input: string;
  /** Ghost-text continuation of `input`; empty when there is none. */
  suggestion: string;
  /** File names Tab could complete to, listed under the input. */
  completions: string[];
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
  /** False until the tabs from the last run are restored; no shell starts before. */
  tabsLoaded: boolean;
  /** Tab whose title is being edited in the tab bar. */
  renamingTabId: string | null;
  paletteOpen: boolean;
  /** Workflow open in the editor; a new one has an id not in `workflows`. */
  editingWorkflow: Workflow | null;
  /** Workflow waiting for its placeholder values. */
  workflowToRun: Workflow | null;
  /** Selected command blocks in the active tab, for "Save as workflow". */
  selectedBlocks: string[];
  /** Agent tasks by id (terminal/agent.ts). */
  agentRuns: Record<string, AgentRun>;
  /** Version that is downloaded and starts with the next launch (terminal/update.ts). */
  update: string | null;

  setActiveTab: (id: string) => void;
  /** Opens a tab starting in `startCwd`, by default the active tab's directory. */
  addTab: (startCwd?: string) => void;
  /** Removes a tab; the last one is replaced with a fresh tab. Use closeSession to also end its shell. */
  removeTab: (id: string) => void;
  updateTab: (id: string, fn: (tab: Tab) => Tab) => void;
  /** An empty title labels the tab after its cwd again. */
  renameTab: (id: string, title: string) => void;
  moveTab: (id: string, index: number) => void;
  setRenamingTab: (id: string | null) => void;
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
  setPaletteOpen: (open: boolean) => void;
  setEditingWorkflow: (workflow: Workflow | null) => void;
  setWorkflowToRun: (workflow: Workflow | null) => void;
  toggleBlockSelected: (blockId: string) => void;
  clearSelection: () => void;
};

export function newTab(startCwd?: string, title = ""): Tab {
  return {
    id: crypto.randomUUID(),
    title,
    blocks: [],
    status: "starting",
    altScreen: false,
    startCwd,
  };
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
  completions: [],
  history: [],
  historyIndex: null,
  accent: ACCENTS[0],
  attachment: null,
  ai: live ? null : mockSettings,
  settingsOpen: false,
  tabsLoaded: !live,
  renamingTabId: null,
  paletteOpen: false,
  editingWorkflow: null,
  workflowToRun: null,
  selectedBlocks: [],
  agentRuns: {},
  update: null,

  setActiveTab: (id) =>
    set((s) =>
      id === s.activeTabId ? {} : { activeTabId: id, attachment: null, selectedBlocks: [] },
    ),
  addTab: (startCwd) =>
    set((s) => {
      const tab = newTab(startCwd ?? selectActiveTab(s).cwd);
      return { tabs: [...s.tabs, tab], activeTabId: tab.id, attachment: null, selectedBlocks: [] };
    }),
  removeTab: (id) =>
    set((s) => {
      const i = s.tabs.findIndex((t) => t.id === id);
      if (i === -1) return {};
      let tabs = s.tabs.filter((t) => t.id !== id);
      if (tabs.length === 0) tabs = [newTab()];
      const activeTabId =
        s.activeTabId === id ? tabs[Math.min(i, tabs.length - 1)].id : s.activeTabId;
      return activeTabId === s.activeTabId
        ? { tabs }
        : { tabs, activeTabId, attachment: null, selectedBlocks: [] };
    }),
  updateTab: (id, fn) => set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? fn(t) : t)) })),
  renameTab: (id, title) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, title: title.trim() } : t)) })),
  moveTab: (id, index) =>
    set((s) => {
      const tab = s.tabs.find((t) => t.id === id);
      if (!tab) return {};
      const tabs = s.tabs.filter((t) => t !== tab);
      tabs.splice(Math.max(0, Math.min(index, tabs.length)), 0, tab);
      return { tabs };
    }),
  setRenamingTab: (renamingTabId) => set({ renamingTabId }),
  setMode: (mode) => set({ mode }),
  // Any edit invalidates the suggestion; terminal/suggest.ts looks for a new one.
  setInput: (input) => set({ input, suggestion: "", completions: [], historyIndex: null }),
  acceptSuggestion: () =>
    set((s) => ({ input: s.input + s.suggestion, suggestion: "", completions: [] })),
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
      return { historyIndex: i, input: s.history[i], suggestion: "", completions: [] };
    }),
  historyNext: () =>
    set((s) => {
      if (s.historyIndex === null) return {};
      const i = s.historyIndex + 1;
      return i >= s.history.length
        ? { historyIndex: null, input: "", completions: [] }
        : { historyIndex: i, input: s.history[i], completions: [] };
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
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  setEditingWorkflow: (editingWorkflow) => set({ editingWorkflow }),
  setWorkflowToRun: (workflowToRun) => set({ workflowToRun }),
  toggleBlockSelected: (blockId) =>
    set((s) => ({
      selectedBlocks: s.selectedBlocks.includes(blockId)
        ? s.selectedBlocks.filter((id) => id !== blockId)
        : [...s.selectedBlocks, blockId],
    })),
  clearSelection: () => set({ selectedBlocks: [] }),
}));

export const selectActiveTab = (s: TerminalState) =>
  s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0];

export function tabLabel(tab: Tab): string {
  if (tab.title) return tab.title;
  const cwd = tab.context?.cwd;
  if (!cwd) return "shell";
  return cwd === "~" || cwd === "/" ? cwd : (cwd.split("/").pop() ?? cwd);
}
