import { editDiff } from "../lib/diff";
import { applyFix, dismissFix, explainFailure, suggestFix, undoFix } from "../terminal/fix";
import type { Block, DiffLine, FileEdit, FixState } from "../types";
import { SparkIcon } from "./icons";
import styles from "./SuggestedFix.module.css";

const PREFIX: Record<DiffLine["kind"], string> = { add: "+ ", del: "- ", ctx: "  " };

type Props = { tabId: string; block: Block; fix: FixState; canRun: boolean };

export function Diff({ edit }: { edit: FileEdit }) {
  return (
    <figure className={styles.file}>
      <figcaption className={styles.path}>
        {edit.path}
        {edit.old === "" && <span className={styles.tag}>new file</span>}
      </figcaption>
      <pre className={styles.diff}>
        {editDiff(edit).map((line, i) => (
          <div key={i} className={styles[line.kind]}>
            {PREFIX[line.kind]}
            {line.text}
          </div>
        ))}
      </pre>
    </figure>
  );
}

export function SuggestedFix({ tabId, block, fix: state, canRun }: Props) {
  const dismiss = (
    <button className={styles.ghost} onClick={() => dismissFix(tabId, block.id)}>
      Dismiss
    </button>
  );

  if (state.status === "loading") {
    return (
      <div className={`${styles.card} ${styles.compact}`} role="status">
        <span className={styles.spinner} aria-hidden="true" />
        <span className={styles.muted}>Looking for a fix…</span>
        <div className={styles.spacer} />
        <button className={styles.ghost} onClick={() => dismissFix(tabId, block.id)}>
          Stop
        </button>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className={`${styles.card} ${styles.compact}`}>
        <span className={styles.muted}>Couldn't suggest a fix: {state.message}</span>
        <div className={styles.spacer} />
        <button className={styles.secondary} onClick={() => suggestFix(tabId, block.id)}>
          Retry
        </button>
        {dismiss}
      </div>
    );
  }

  const { fix, applying, backup, applyError } = state;
  const hasEdits = fix.edits.length > 0;
  const command = fix.command ?? (hasEdits ? block.command : null);
  const rerun = command === block.command;
  const primary = !hasEdits
    ? command && `Run ${rerun ? "again" : "it"}`
    : backup
      ? rerun
        ? "Run again"
        : "Run it"
      : command
        ? `Apply fix and ${rerun ? "rerun" : "run"}`
        : "Apply fix";

  return (
    <div className={styles.card}>
      <div className={styles.title}>
        <SparkIcon />
        Suggested fix
      </div>
      <p className={styles.explanation}>{fix.explanation}</p>
      {fix.note && <p className={styles.note}>{fix.note}</p>}
      {fix.edits.map((edit, i) => (
        <Diff key={i} edit={edit} />
      ))}
      {command && !rerun && (
        <div className={styles.command}>
          <span className={styles.muted}>Runs</span>
          <code>{command}</code>
        </div>
      )}
      {backup && (
        <p className={styles.applied} role="status">
          ✓ Applied to {fix.edits.length === 1 ? fix.edits[0].path : `${fix.edits.length} files`}.
          The original is backed up.
          <button className={styles.link} onClick={() => undoFix(tabId, block.id)}>
            Undo
          </button>
        </p>
      )}
      {applyError && <p className={styles.error}>{applyError}</p>}
      <div className={styles.actions}>
        {primary && (
          <button
            className={styles.primary}
            disabled={applying || (!!command && !canRun)}
            onClick={() => applyFix(tabId, block.id)}
          >
            {applying ? "Applying…" : primary}
          </button>
        )}
        <button className={styles.secondary} onClick={() => explainFailure(tabId, block.id)}>
          Explain
        </button>
        {dismiss}
      </div>
    </div>
  );
}
