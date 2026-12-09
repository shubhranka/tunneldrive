import { useState, type FormEvent } from "react";
import { parseCommands, workflowParams } from "../lib/workflow";
import { useTerminal } from "../state/terminal";
import { deleteWorkflow, saveWorkflow } from "../terminal/workflows";
import type { Workflow } from "../types";
import { Dialog, dialogStyles as styles } from "./Dialog";

export function WorkflowEditor({ workflow }: { workflow: Workflow }) {
  const exists = useTerminal((s) => s.workflows.some((w) => w.id === workflow.id));
  const close = () => useTerminal.getState().setEditingWorkflow(null);
  const [name, setName] = useState(workflow.name);
  const [text, setText] = useState(workflow.commands.join("\n"));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const commands = parseCommands(text);
  const params = workflowParams(commands);
  const canSave = name.trim() !== "" && commands.length > 0;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    try {
      await saveWorkflow({ id: workflow.id, name: name.trim(), commands });
      close();
    } catch (err) {
      setError(String(err));
    }
  };

  const remove = async () => {
    if (!confirmDelete) return setConfirmDelete(true);
    try {
      await deleteWorkflow(workflow.id);
      close();
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <Dialog title={exists ? "Edit workflow" : "New workflow"} onClose={close}>
      <form className={styles.form} onSubmit={save}>
        <div className={styles.field}>
          <label htmlFor="workflow-name">Name</label>
          <input
            id="workflow-name"
            className={styles.input}
            value={name}
            placeholder="Deploy to staging"
            autoFocus
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="workflow-commands">Commands</label>
          <textarea
            id="workflow-commands"
            className={`${styles.input} ${styles.textarea}`}
            value={text}
            placeholder={"git pull\nnpm run deploy -- --env {{env}}"}
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
          />
          <span className={styles.help}>
            One per line. They run in order and stop at the first failure. Write {"{{name}}"} for a
            value you fill in when it runs.
          </span>
          {params.length > 0 && <span className={styles.help}>Asks for: {params.join(", ")}</span>}
        </div>
        {error && <p className={styles.error}>{error}</p>}
        <div className={styles.actions}>
          {exists && (
            <button type="button" className={styles.danger} onClick={remove}>
              {confirmDelete ? "Delete for good" : "Delete"}
            </button>
          )}
          <div className={styles.spacer} />
          <button type="button" className={styles.ghost} onClick={close}>
            Cancel
          </button>
          <button type="submit" className={styles.primary} disabled={!canSave}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}
