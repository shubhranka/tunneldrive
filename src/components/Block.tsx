import { memo, useEffect, useState } from "react";
import { formatDuration } from "../lib/format";
import { plainOutput } from "../lib/output";
import { useNow } from "../lib/useNow";
import { useTerminal } from "../state/terminal";
import { useBlockOutput } from "../terminal/blockScreen";
import { suggestFix } from "../terminal/fix";
import { runCommand, stopCommand } from "../terminal/sessions";
import type { Block as BlockData } from "../types";
import { AnsiSegments } from "./AnsiText";
import styles from "./Block.module.css";
import { StopIcon } from "./icons";
import { SuggestedFix } from "./SuggestedFix";

type Props = {
  block: BlockData;
  tabId: string;
  /** The shell is at a prompt, so the command can run again. */
  canRerun: boolean;
  /** Picked for "Save as workflow". */
  selected: boolean;
};

function Duration({ block }: { block: BlockData }) {
  const running = block.exitCode === null && block.startedAt !== undefined;
  const now = useNow(running);
  const ms = running ? now - block.startedAt! : block.durationMs;
  if (ms === undefined) return null;
  return <span className={styles.muted}>{formatDuration(Math.max(0, ms))}</span>;
}

export function CopyButton({ label, text }: { label: string; text: () => string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(id);
  }, [copied]);
  const copy = () => navigator.clipboard.writeText(text()).then(() => setCopied(true));
  return (
    <button className={styles.action} onClick={copy}>
      {copied ? "Copied" : label}
    </button>
  );
}

export const Block = memo(function Block({ block, tabId, canRerun, selected }: Props) {
  const failed = block.exitCode !== null && block.exitCode !== 0;
  // Still running while the shell is busy; a block left open by a shell that exited isn't.
  const running = block.exitCode === null && block.startedAt !== undefined && !canRerun;
  const label = `Command block: ${block.command}${failed ? ", failed" : ""}`;
  const output = useBlockOutput(block);

  return (
    <section
      id={`block-${block.id}`}
      aria-label={label}
      className={[styles.block, failed && styles.failed, selected && styles.selected]
        .filter(Boolean)
        .join(" ")}
    >
      <div className={styles.meta}>
        <span className={styles.cwd}>{block.cwd}</span>
        {block.gitBranch && <span className={styles.muted}>git:({block.gitBranch})</span>}
        {failed && <span className={styles.exit}>exit {block.exitCode}</span>}
        <div className={styles.spacer} />
        <div className={styles.actions}>
          <CopyButton label="Copy command" text={() => block.command} />
          {block.output && (
            <CopyButton label="Copy output" text={() => plainOutput(block.output)} />
          )}
          {failed && !block.fix && (
            <button className={styles.action} onClick={() => suggestFix(tabId, block.id)}>
              Suggest fix
            </button>
          )}
          {canRerun && (
            <button className={styles.action} onClick={() => runCommand(tabId, block.command)}>
              Rerun
            </button>
          )}
          <button
            aria-pressed={selected}
            className={styles.action}
            onClick={() => useTerminal.getState().toggleBlockSelected(block.id)}
          >
            {selected ? "Selected" : "Select"}
          </button>
        </div>
        {running && (
          <button
            className={styles.stop}
            title={block.stuck ? "It didn't stop when asked, so kill it" : "Stop the command"}
            onClick={() => stopCommand(tabId, block.id)}
          >
            <StopIcon />
            {block.stuck ? "Force stop" : "Stop"}
          </button>
        )}
        <Duration block={block} />
      </div>
      <div className={styles.command}>{block.command}</div>
      {output.length > 0 && (
        <pre className={styles.output}>
          {block.truncated && <div className={styles.muted}>… earlier output trimmed</div>}
          <AnsiSegments segments={output} />
        </pre>
      )}
      {block.fix && <SuggestedFix tabId={tabId} block={block} fix={block.fix} canRun={canRerun} />}
    </section>
  );
});
