import { useRef, useState, type KeyboardEvent } from "react";
import { tabLabel, useTerminal } from "../state/terminal";
import { closeSession } from "../terminal/sessions";
import type { Tab } from "../types";
import { CloseIcon, LogoMark, PlusIcon } from "./icons";
import styles from "./TabBar.module.css";
import { UpdateButton } from "./UpdateButton";

/** Edits a tab's title in place. Clearing it labels the tab after its directory again. */
function TitleEditor({ tab }: { tab: Tab }) {
  const label = tabLabel(tab);
  const [value, setValue] = useState(label);
  const done = useRef(false);

  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const { renameTab, setRenamingTab } = useTerminal.getState();
    // An unchanged automatic label stays automatic.
    if (save && !(value.trim() === label && !tab.title)) renameTab(tab.id, value);
    setRenamingTab(null);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  };

  return (
    <input
      aria-label="Tab name"
      className={styles.rename}
      value={value}
      size={Math.max(6, value.length)}
      autoFocus
      spellCheck={false}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => finish(true)}
    />
  );
}

export function TabBar() {
  const tabs = useTerminal((s) => s.tabs);
  const activeTabId = useTerminal((s) => s.activeTabId);
  const renamingTabId = useTerminal((s) => s.renamingTabId);
  const setActiveTab = useTerminal((s) => s.setActiveTab);
  const setRenamingTab = useTerminal((s) => s.setRenamingTab);
  const moveTab = useTerminal((s) => s.moveTab);
  const addTab = useTerminal((s) => s.addTab);
  const setPaletteOpen = useTerminal((s) => s.setPaletteOpen);
  const dragged = useRef<string | null>(null);

  return (
    <div className={styles.bar}>
      <span className={styles.logo} title="TunnelDrive">
        <LogoMark />
      </span>
      <div role="tablist" aria-label="Sessions" className={styles.tabs}>
        {tabs.map((tab, index) => {
          const active = tab.id === activeTabId;
          const label = tabLabel(tab);
          const renaming = tab.id === renamingTabId;
          return (
            <div
              key={tab.id}
              className={active ? `${styles.tab} ${styles.active}` : styles.tab}
              draggable={!renaming}
              // Middle-click closes, as in browsers.
              onAuxClick={(e) => e.button === 1 && closeSession(tab.id)}
              onDragStart={(e) => {
                dragged.current = tab.id;
                e.dataTransfer?.setData("text/plain", label);
              }}
              onDragOver={(e) => dragged.current && e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dragged.current) moveTab(dragged.current, index);
                dragged.current = null;
              }}
              onDragEnd={() => (dragged.current = null)}
            >
              {renaming ? (
                <TitleEditor tab={tab} />
              ) : (
                <button
                  role="tab"
                  aria-selected={active}
                  title="Double-click to rename, drag to reorder"
                  className={styles.select}
                  onClick={() => setActiveTab(tab.id)}
                  onDoubleClick={() => setRenamingTab(tab.id)}
                >
                  {active && <span className={styles.dot} />}
                  {label}
                </button>
              )}
              <button
                aria-label={`Close ${label}`}
                title="Close tab"
                className={styles.close}
                onClick={() => closeSession(tab.id)}
              >
                <CloseIcon />
              </button>
            </div>
          );
        })}
      </div>
      <button aria-label="New tab" className={styles.iconButton} onClick={() => addTab()}>
        <PlusIcon />
      </button>
      <div className={styles.spacer} />
      <UpdateButton />
      <button className={styles.palette} onClick={() => setPaletteOpen(true)}>
        Command palette <kbd className={styles.kbd}>⌘K</kbd>
      </button>
    </div>
  );
}
