import { formatDuration } from "../lib/format";
import type { Block as BlockData } from "../types";
import { AnsiText } from "./AnsiText";
import styles from "./Block.module.css";
import { SuggestedFix } from "./SuggestedFix";

export function Block({ block }: { block: BlockData }) {
  const failed = block.exitCode !== null && block.exitCode !== 0;
  const label = `Command block: ${block.command}${failed ? ", failed" : ""}`;

  return (
    <section
      aria-label={label}
      className={failed ? `${styles.block} ${styles.failed}` : styles.block}
    >
      <div className={styles.meta}>
        <span className={styles.cwd}>{block.cwd}</span>
        {block.gitBranch && <span className={styles.muted}>git:({block.gitBranch})</span>}
        {failed && <span className={styles.exit}>exit {block.exitCode}</span>}
        <div className={styles.spacer} />
        {block.durationMs !== undefined && (
          <span className={styles.muted}>{formatDuration(block.durationMs)}</span>
        )}
      </div>
      <div className={styles.command}>{block.command}</div>
      {block.output && (
        <pre className={styles.output}>
          <AnsiText text={block.output} />
        </pre>
      )}
      {block.fix && <SuggestedFix blockId={block.id} fix={block.fix} />}
    </section>
  );
}
