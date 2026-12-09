import { useState, type FormEvent } from "react";
import { fillWorkflow, workflowParams } from "../lib/workflow";
import { useTerminal } from "../state/terminal";
import { lastWorkflowValues, runWorkflowWith } from "../terminal/workflows";
import type { Workflow } from "../types";
import { Dialog, dialogStyles as styles } from "./Dialog";

/** Asks for a workflow's placeholder values, then runs it. */
export function WorkflowRunner({ workflow }: { workflow: Workflow }) {
  const close = () => useTerminal.getState().setWorkflowToRun(null);
  const params = workflowParams(workflow.commands);
  const [values, setValues] = useState(() => lastWorkflowValues(workflow.id));
  const ready = params.every((p) => values[p]?.trim());

  const run = (e: FormEvent) => {
    e.preventDefault();
    if (ready) runWorkflowWith(workflow, values);
  };

  return (
    <Dialog title={`Run ${workflow.name}`} onClose={close}>
      <form className={styles.form} onSubmit={run}>
        {params.map((param, i) => (
          <div key={param} className={styles.field}>
            <label htmlFor={`param-${param}`}>{param}</label>
            <input
              id={`param-${param}`}
              className={styles.input}
              value={values[param] ?? ""}
              autoFocus={i === 0}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setValues({ ...values, [param]: e.target.value })}
            />
          </div>
        ))}
        <pre aria-label="Commands to run" className={styles.code}>
          {fillWorkflow(workflow.commands, values).join("\n")}
        </pre>
        <div className={styles.actions}>
          <button type="button" className={styles.ghost} onClick={close}>
            Cancel
          </button>
          <button type="submit" className={styles.primary} disabled={!ready}>
            Run
          </button>
        </div>
      </form>
    </Dialog>
  );
}
