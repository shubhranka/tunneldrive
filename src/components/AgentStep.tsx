import { memo } from "react";
import { useTerminal } from "../state/terminal";
import {
  approveStep,
  retryStep,
  setAutoRun,
  skipStep,
  stopAgent,
  undoAgentEdit,
} from "../terminal/agent";
import type { AgentBlock } from "../types";
import styles from "./AgentStep.module.css";
import fix from "./SuggestedFix.module.css";
import { Diff } from "./SuggestedFix";
import { SparkIcon } from "./icons";

type Props = {
  step: AgentBlock;
  /** The newest step of its task, which holds the task's controls. */
  latest: boolean;
  /** The shell is at a prompt, so a command can run. */
  canRun: boolean;
};

function report(error: unknown) {
  console.error("[TunnelDrive]", error);
}

const STATUS: Partial<Record<AgentBlock["status"], string>> = {
  skipped: "Skipped",
  stopped: "Stopped",
};

export const AgentStep = memo(function AgentStep({ step, latest, canRun }: Props) {
  const run = useTerminal((s) => s.agentRuns[step.runId]);
  const { action, status } = step;
  const working = run?.status === "working";

  return (
    <section
      aria-label={step.task ? `Agent task: ${step.task}` : "Agent step"}
      className={styles.step}
    >
      {step.task && (
        <div className={styles.task}>
          <span className={styles.icon}>
            <SparkIcon size={14} />
          </span>
          <span className={styles.label}>Agent</span>
          <span className={styles.taskText}>{step.task}</span>
        </div>
      )}

      {status === "thinking" && (
        <div className={styles.row} role="status">
          <span className={fix.spinner} aria-hidden="true" />
          <span className={fix.muted}>Thinking…</span>
        </div>
      )}
      {step.thought && <p className={styles.thought}>{step.thought}</p>}

      {action?.type === "run" && (
        <div className={styles.command}>
          <code>{action.command}</code>
          {step.risky && status === "pending" && (
            <span className={styles.risky}>May be destructive, so it always asks</span>
          )}
        </div>
      )}
      {action?.type === "edit" && action.edits.map((edit, i) => <Diff key={i} edit={edit} />)}
      {action?.type === "done" && <p className={styles.summary}>{action.summary}</p>}

      {status === "pending" && action && (
        <div className={fix.actions}>
          <button
            className={fix.primary}
            disabled={action.type === "run" && !canRun}
            onClick={() => approveStep(step.id)}
          >
            {action.type === "run" ? "Run" : "Apply edits"}
          </button>
          <button className={fix.secondary} onClick={() => skipStep(step.id)}>
            Skip
          </button>
        </div>
      )}
      {status === "running" && (
        <div className={styles.row} role="status">
          <span className={fix.spinner} aria-hidden="true" />
          <span className={fix.muted}>
            {action?.type === "edit" ? "Applying…" : "Running below…"}
          </span>
        </div>
      )}
      {status === "done" && action?.type === "edit" && (
        <p className={fix.applied}>
          {step.backup ? "✓ Applied. The originals are backed up." : (step.error ?? "✓ Applied.")}
          {step.backup && (
            <button className={fix.link} onClick={() => undoAgentEdit(step.id).catch(report)}>
              Undo
            </button>
          )}
        </p>
      )}
      {STATUS[status] && <p className={fix.muted}>{STATUS[status]}</p>}
      {status === "error" && step.error && <p className={fix.error}>{step.error}</p>}
      {status === "stopped" && step.error && <p className={fix.muted}>{step.error}</p>}

      {latest && working && (
        <div className={styles.controls}>
          {status === "error" && (
            <button className={fix.secondary} onClick={() => retryStep(step.id)}>
              Retry
            </button>
          )}
          <label className={styles.auto}>
            <input
              type="checkbox"
              checked={run.autoRun}
              onChange={(e) => setAutoRun(run.id, e.target.checked)}
            />
            Auto-run safe steps
          </label>
          <div className={styles.spacer} />
          <button className={fix.ghost} onClick={() => stopAgent(run.id)}>
            Stop task
          </button>
        </div>
      )}
    </section>
  );
});
