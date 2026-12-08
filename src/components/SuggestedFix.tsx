import { useTerminal } from "../state/terminal";
import type { DiffLine, SuggestedFix as Fix } from "../types";
import { SparkIcon } from "./icons";
import styles from "./SuggestedFix.module.css";

const PREFIX: Record<DiffLine["kind"], string> = { add: "+ ", del: "- ", ctx: "  " };

export function SuggestedFix({ blockId, fix }: { blockId: string; fix: Fix }) {
  const dismissFix = useTerminal((s) => s.dismissFix);

  return (
    <div className={styles.card}>
      <div className={styles.title}>
        <SparkIcon />
        Suggested fix
      </div>
      <p className={styles.explanation}>{fix.explanation}</p>
      <pre className={styles.diff}>
        {fix.diff.map((line, i) => (
          <div key={i} className={styles[line.kind]}>
            {PREFIX[line.kind]}
            {line.text}
          </div>
        ))}
      </pre>
      <div className={styles.actions}>
        <button className={styles.primary}>Apply fix and rerun</button>
        <button className={styles.secondary}>Explain</button>
        <button className={styles.ghost} onClick={() => dismissFix(blockId)}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
