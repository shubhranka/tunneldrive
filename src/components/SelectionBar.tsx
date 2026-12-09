import { useTerminal } from "../state/terminal";
import { saveSelectionAsWorkflow } from "../terminal/workflows";
import styles from "./SelectionBar.module.css";

/** Shown while command blocks are selected. */
export function SelectionBar() {
  const count = useTerminal((s) => s.selectedBlocks.length);
  const clear = useTerminal((s) => s.clearSelection);
  if (count === 0) return null;
  return (
    <div role="toolbar" aria-label="Selected commands" className={styles.bar}>
      <span className={styles.count}>
        {count} {count === 1 ? "command" : "commands"} selected
      </span>
      <div className={styles.spacer} />
      <button className={styles.primary} onClick={saveSelectionAsWorkflow}>
        Save as workflow
      </button>
      <button className={styles.ghost} onClick={clear}>
        Clear
      </button>
    </div>
  );
}
