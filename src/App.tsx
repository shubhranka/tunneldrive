import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type RefObject,
} from "react";
import styles from "./App.module.css";
import { AgentStep } from "./components/AgentStep";
import { AiBlock } from "./components/AiBlock";
import { Block } from "./components/Block";
import { CommandPalette } from "./components/CommandPalette";
import { Composer } from "./components/Composer";
import { SelectionBar } from "./components/SelectionBar";
import { Settings } from "./components/Settings";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { WorkflowEditor } from "./components/WorkflowEditor";
import { WorkflowRunner } from "./components/WorkflowRunner";
import { lastCommand } from "./state/blocks";
import { selectActiveTab, useTerminal } from "./state/terminal";
import { loadSaved } from "./terminal/ai";
import { AltScreen } from "./terminal/AltScreen";
import { startSession } from "./terminal/sessions";
import { restoreTabs } from "./terminal/tabs";
import { watchForUpdates } from "./terminal/update";
import { useTerminalSize } from "./terminal/useTerminalSize";
import { loadWorkflows } from "./terminal/workflows";

/** Scrolls to the newest output unless the user has scrolled up to read. */
function useStickToBottom(ref: RefObject<HTMLElement | null>, mounted: boolean, content: unknown) {
  const stuck = useRef(true);
  const resizes = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    stuck.current = true;
    const onScroll = () => {
      stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    };
    // Blocks also grow after their content changes (output is laid out a frame later),
    // and the area shrinks when the composer grows.
    const observer = new ResizeObserver(() => {
      if (stuck.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    resizes.current = observer;
    el.addEventListener("scroll", onScroll);
    return () => {
      el.removeEventListener("scroll", onScroll);
      observer.disconnect();
      resizes.current = null;
    };
  }, [ref, mounted]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = resizes.current;
    if (observer) {
      observer.disconnect();
      observer.observe(el);
      for (const child of el.children) observer.observe(child);
    }
    if (stuck.current) el.scrollTop = el.scrollHeight;
  }, [ref, content]);
}

/** ⌘I (Ctrl-I elsewhere): ask the AI about the newest command in the active tab. */
function useAskShortcut() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "i") return;
      const state = useTerminal.getState();
      const tab = selectActiveTab(state);
      if (tab.altScreen) return; // the full-screen program gets the key
      e.preventDefault();
      state.setMode("ask");
      state.setAttachment(lastCommand(tab)?.id ?? null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

const isMac = navigator.userAgent.includes("Mac");

/**
 * ⌘K palette, ⌘T new tab, ⌘1–⌘9 switch tabs (⌘9 is the last one). Elsewhere
 * Ctrl-Shift, which full-screen programs don't use. Ignored while a dialog is open.
 */
function useTabShortcuts() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && e.shiftKey;
      if (!mod || e.altKey) return;
      const state = useTerminal.getState();
      if (state.settingsOpen || state.editingWorkflow || state.workflowToRun) return;
      const key = e.key.toLowerCase();
      // Shift changes e.key for digits, so read the physical key.
      const digit = /^Digit([1-9])$/.exec(e.code)?.[1];
      if (key === "k") {
        state.setPaletteOpen(!state.paletteOpen);
      } else if (state.paletteOpen) {
        return;
      } else if (key === "t") {
        state.addTab();
      } else if (digit) {
        const n = Number(digit);
        const tab = n === 9 ? state.tabs[state.tabs.length - 1] : state.tabs[n - 1];
        if (!tab) return;
        state.setActiveTab(tab.id);
      } else {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

export default function App() {
  const tabs = useTerminal((s) => s.tabs);
  const tab = useTerminal(selectActiveTab);
  const accent = useTerminal((s) => s.accent);
  const settingsOpen = useTerminal((s) => s.settingsOpen);
  const paletteOpen = useTerminal((s) => s.paletteOpen);
  const editingWorkflow = useTerminal((s) => s.editingWorkflow);
  const workflowToRun = useTerminal((s) => s.workflowToRun);
  const tabsLoaded = useTerminal((s) => s.tabsLoaded);
  const selectedBlocks = useTerminal((s) => s.selectedBlocks);
  const mainRef = useRef<HTMLElement>(null);
  const blocksRef = useRef<HTMLDivElement>(null);
  // The block list is swapped out while a full-screen program runs.
  const showBlocks = !tab.altScreen;
  // Each agent task's newest step carries its controls.
  const latestSteps = useMemo(() => {
    const latest = new Map<string, string>();
    tab.blocks.forEach((b) => b.kind === "agent" && latest.set(b.runId, b.id));
    return new Set(latest.values());
  }, [tab.blocks]);

  useEffect(() => {
    if (tabsLoaded) tabs.filter((t) => t.status === "starting").forEach((t) => startSession(t.id));
  }, [tabs, tabsLoaded]);
  useEffect(() => {
    loadSaved();
    loadWorkflows();
    restoreTabs();
    watchForUpdates();
  }, []);
  useAskShortcut();
  useTabShortcuts();
  useTerminalSize(mainRef);
  useStickToBottom(blocksRef, showBlocks, tab.blocks);

  return (
    <div className={styles.app} style={{ "--accent": accent } as CSSProperties}>
      <TabBar />
      <div className={styles.body}>
        <Sidebar />
        <main ref={mainRef} className={styles.main}>
          {showBlocks ? (
            <>
              <div ref={blocksRef} className={styles.blocks}>
                {tab.blocks.map((block) =>
                  block.kind === "agent" ? (
                    <AgentStep
                      key={block.id}
                      step={block}
                      latest={latestSteps.has(block.id)}
                      canRun={tab.status === "ready"}
                    />
                  ) : block.kind === "ai" ? (
                    <AiBlock
                      key={block.id}
                      block={block}
                      tabId={tab.id}
                      canRun={tab.status === "ready"}
                    />
                  ) : (
                    <Block
                      key={block.id}
                      block={block}
                      tabId={tab.id}
                      canRerun={tab.status === "ready"}
                      selected={selectedBlocks.includes(block.id)}
                    />
                  ),
                )}
              </div>
              <SelectionBar />
              <Composer />
            </>
          ) : (
            <AltScreen key={tab.id} tabId={tab.id} />
          )}
        </main>
      </div>
      {settingsOpen && <Settings />}
      {paletteOpen && <CommandPalette />}
      {editingWorkflow && <WorkflowEditor key={editingWorkflow.id} workflow={editingWorkflow} />}
      {workflowToRun && <WorkflowRunner key={workflowToRun.id} workflow={workflowToRun} />}
    </div>
  );
}
