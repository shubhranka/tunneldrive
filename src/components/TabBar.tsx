import { tabLabel, useTerminal } from "../state/terminal";
import { PlusIcon } from "./icons";
import styles from "./TabBar.module.css";

export function TabBar() {
  const tabs = useTerminal((s) => s.tabs);
  const activeTabId = useTerminal((s) => s.activeTabId);
  const setActiveTab = useTerminal((s) => s.setActiveTab);
  const addTab = useTerminal((s) => s.addTab);

  return (
    <div className={styles.bar}>
      <div role="tablist" aria-label="Sessions" className={styles.tabs}>
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          return (
            <button
              key={tab.id}
              role="tab"
              aria-selected={active}
              className={active ? `${styles.tab} ${styles.active}` : styles.tab}
              onClick={() => setActiveTab(tab.id)}
            >
              {active && <span className={styles.dot} />}
              {tabLabel(tab)}
            </button>
          );
        })}
      </div>
      <button aria-label="New tab" className={styles.iconButton} onClick={addTab}>
        <PlusIcon />
      </button>
      <div className={styles.spacer} />
      <button className={styles.palette}>
        Command palette <kbd className={styles.kbd}>⌘K</kbd>
      </button>
    </div>
  );
}
