import { Command, defaultFilter } from "cmdk";
import { useState, type ReactNode } from "react";
import { lastCommand } from "../state/blocks";
import { selectActiveTab, tabLabel, useTerminal } from "../state/terminal";
import { startAgent } from "../terminal/agent";
import { askAi, updateAiSettings } from "../terminal/ai";
import { suggestFix } from "../terminal/fix";
import { closeSession, runCommand } from "../terminal/sessions";
import { newWorkflow, saveSelectionAsWorkflow, startWorkflow } from "../terminal/workflows";
import styles from "./CommandPalette.module.css";

const HISTORY_ITEMS = 50;

type Action = { id: string; label: string; shortcut?: string; run: () => void };

const focusComposer = () => document.getElementById("cmd")?.focus();

function report(error: unknown) {
  console.error("[TunnelDrive]", error);
}

// Match on what the item shows; values are only ids.
const filter = (_value: string, search: string, keywords?: string[]) =>
  defaultFilter(keywords?.join(" ") ?? "", search);

function Item({
  id,
  label,
  hint,
  onSelect,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  onSelect: () => void;
}) {
  return (
    <Command.Item value={id} keywords={[label]} className={styles.item} onSelect={onSelect}>
      <span className={styles.label}>{label}</span>
      {hint && <span className={styles.hint}>{hint}</span>}
    </Command.Item>
  );
}

/** Newest first, without repeats. */
function recentCommands(history: string[], limit: number): string[] {
  const seen = new Set<string>();
  for (let i = history.length - 1; i >= 0 && seen.size < limit; i--) seen.add(history[i]);
  return [...seen];
}

export function CommandPalette() {
  const state = useTerminal();
  const [search, setSearch] = useState("");
  const tab = selectActiveTab(state);
  const tabIndex = state.tabs.indexOf(tab);
  const last = lastCommand(tab);
  const ai = state.ai?.settings;

  const close = () => {
    state.setPaletteOpen(false);
    focusComposer();
  };
  // Close first, so a dialog the action opens isn't covered.
  const select = (run: () => void) => () => {
    close();
    run();
  };

  const actions: Action[] = [
    { id: "new-tab", label: "New tab", shortcut: "⌘T", run: () => state.addTab() },
    { id: "rename-tab", label: "Rename tab", run: () => state.setRenamingTab(tab.id) },
    { id: "close-tab", label: "Close tab", run: () => closeSession(tab.id) },
    ...(tabIndex > 0
      ? [{ id: "tab-left", label: "Move tab left", run: () => state.moveTab(tab.id, tabIndex - 1) }]
      : []),
    ...(tabIndex < state.tabs.length - 1
      ? [
          {
            id: "tab-right",
            label: "Move tab right",
            run: () => state.moveTab(tab.id, tabIndex + 1),
          },
        ]
      : []),
    { id: "ask", label: "Ask AI", run: () => state.setMode("ask") },
    ...(last
      ? [
          {
            id: "ask-last",
            label: "Ask AI about the last command",
            shortcut: "⌘I",
            run: () => {
              state.setMode("ask");
              state.setAttachment(last.id);
            },
          },
        ]
      : []),
    ...(last && last.exitCode !== null && last.exitCode !== 0 && !last.fix
      ? [
          {
            id: "fix-last",
            label: "Suggest a fix for the last command",
            run: () => suggestFix(tab.id, last.id),
          },
        ]
      : []),
    ...(last && tab.status === "ready"
      ? [
          {
            id: "rerun-last",
            label: "Run the last command again",
            run: () => runCommand(tab.id, last.command),
          },
        ]
      : []),
    { id: "new-workflow", label: "New workflow", run: () => newWorkflow() },
    ...(state.selectedBlocks.length > 0
      ? [
          {
            id: "save-selection",
            label: "Save selected commands as a workflow",
            run: saveSelectionAsWorkflow,
          },
        ]
      : []),
    { id: "settings", label: "AI settings", run: () => state.setSettingsOpen(true) },
    ...(ai
      ? [
          {
            id: "toggle-manual-only",
            label: ai.manualOnly
              ? "Let the AI help automatically again"
              : "Only send to the AI when I press a button",
            run: () => updateAiSettings({ manualOnly: !ai.manualOnly }).catch(report),
          },
          ...(ai.manualOnly
            ? []
            : [
                {
                  id: "toggle-autosuggest",
                  label: `Turn ${ai.autosuggest ? "off" : "on"} AI command completion`,
                  run: () => updateAiSettings({ autosuggest: !ai.autosuggest }).catch(report),
                },
                {
                  id: "toggle-autofix",
                  label: `Turn ${ai.autoFix ? "off" : "on"} fix suggestions for failed commands`,
                  run: () => updateAiSettings({ autoFix: !ai.autoFix }).catch(report),
                },
              ]),
        ]
      : []),
  ];

  const question = search.trim();

  return (
    <div className={styles.backdrop} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <Command
        label="Command palette"
        className={styles.palette}
        filter={filter}
        loop
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            close();
          }
        }}
      >
        <Command.Input
          autoFocus
          className={styles.input}
          value={search}
          onValueChange={setSearch}
          placeholder="Search workflows, tabs, actions and history"
        />
        <Command.List className={styles.list}>
          {!question && <Command.Empty className={styles.empty}>Nothing matches.</Command.Empty>}
          {state.workflows.length > 0 && (
            <Command.Group heading="Workflows" className={styles.group}>
              {state.workflows.map((w) => (
                <Item
                  key={w.id}
                  id={`workflow:${w.id}`}
                  label={w.name}
                  hint={`${w.commands.length} ${w.commands.length === 1 ? "command" : "commands"}`}
                  onSelect={select(() => startWorkflow(w))}
                />
              ))}
            </Command.Group>
          )}
          <Command.Group heading="Tabs" className={styles.group}>
            {state.tabs.map((t, i) => (
              <Item
                key={t.id}
                id={`tab:${t.id}`}
                label={tabLabel(t)}
                hint={t.id === tab.id ? "current" : i < 9 ? `⌘${i + 1}` : undefined}
                onSelect={select(() => state.setActiveTab(t.id))}
              />
            ))}
          </Command.Group>
          <Command.Group heading="Actions" className={styles.group}>
            {actions.map((a) => (
              <Item
                key={a.id}
                id={`action:${a.id}`}
                label={a.label}
                hint={a.shortcut && <kbd>{a.shortcut}</kbd>}
                onSelect={select(a.run)}
              />
            ))}
          </Command.Group>
          <Command.Group heading="History" className={styles.group}>
            {recentCommands(state.history, HISTORY_ITEMS).map((command) => (
              <Item
                key={command}
                id={`history:${command}`}
                label={command}
                onSelect={select(() => {
                  state.setMode("cmd");
                  state.setInput(command);
                })}
              />
            ))}
          </Command.Group>
          {question && (
            <Command.Group heading="AI" className={styles.group} forceMount>
              <Command.Item
                value="ask-ai"
                className={styles.item}
                forceMount
                onSelect={select(() => askAi(tab.id, question))}
              >
                <span className={styles.label}>Ask AI: {question}</span>
              </Command.Item>
              <Command.Item
                value="start-agent"
                className={styles.item}
                forceMount
                onSelect={select(() => startAgent(tab.id, question))}
              >
                <span className={styles.label}>Start agent task: {question}</span>
              </Command.Item>
            </Command.Group>
          )}
        </Command.List>
      </Command>
    </div>
  );
}
