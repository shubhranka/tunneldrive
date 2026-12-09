import { tabLabel, useTerminal } from "../state/terminal";
import { closeSession } from "../terminal/sessions";
import { CloseIcon, PlusIcon } from "./icons";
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
          const label = tabLabel(tab);
          return (
            <div
              key={tab.id}
              className={active ? `${styles.tab} ${styles.active}` : styles.tab}
              // Middle-click closes, as in browsers.
              onAuxClick={(e) => e.button === 1 && closeSession(tab.id)}
            >
              <button
                role="tab"
                aria-selected={active}
                className={styles.select}
                onClick={() => setActiveTab(tab.id)}
              >
                {active && <span className={styles.dot} />}
                {label}
              </button>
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
