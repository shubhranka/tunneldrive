import { create } from "zustand";
import type { ContextChips, InputMode, SidebarItem, Tab } from "../types";
import {
  mockContext,
  mockInput,
  mockRecentAsks,
  mockSuggestion,
  mockTabs,
  mockWorkflows,
} from "../mocks/session";

export const ACCENTS = ["#7AA2F7", "#A3E635", "#F2A33A", "#C4A1FF"] as const;

type TerminalState = {
  tabs: Tab[];
  activeTabId: string;
  workflows: SidebarItem[];
  recentAsks: SidebarItem[];
  context: ContextChips;
  mode: InputMode;
  input: string;
  /** Ghost-text continuation of `input`; empty when there is none. */
  suggestion: string;
  accent: string;
  aiModel: string;

  setActiveTab: (id: string) => void;
  addTab: () => void;
  setMode: (mode: InputMode) => void;
  setInput: (input: string) => void;
  acceptSuggestion: () => void;
  dismissSuggestion: () => void;
  dismissFix: (blockId: string) => void;
};

let nextTab = 1;

export const useTerminal = create<TerminalState>((set) => ({
  tabs: mockTabs,
  activeTabId: mockTabs[0].id,
  workflows: mockWorkflows,
  recentAsks: mockRecentAsks,
  context: mockContext,
  mode: "cmd",
  input: mockInput,
  suggestion: mockSuggestion,
  accent: ACCENTS[0],
  aiModel: "Auto",

  setActiveTab: (id) => set({ activeTabId: id }),
  addTab: () =>
    set((s) => {
      const tab: Tab = { id: `new-${nextTab}`, title: `shell ${nextTab++}`, blocks: [] };
      return { tabs: [...s.tabs, tab], activeTabId: tab.id };
    }),
  setMode: (mode) => set({ mode }),
  // Until autosuggest lands (Phase 4) any edit invalidates the suggestion.
  setInput: (input) => set({ input, suggestion: "" }),
  acceptSuggestion: () => set((s) => ({ input: s.input + s.suggestion, suggestion: "" })),
  dismissSuggestion: () => set({ suggestion: "" }),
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
