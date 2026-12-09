import { providerLabel } from "../lib/providers";
import { useTerminal } from "../state/terminal";
import { useEffect, useState } from "react";
import { clearAsks, deleteAsk, openAsk } from "../terminal/ai";
import { newWorkflow, startWorkflow } from "../terminal/workflows";
import { CloseIcon, EditIcon, PlusIcon } from "./icons";
import styles from "./Sidebar.module.css";

function report(error: unknown) {
  console.error("[TunnelDrive]", error);
}

function RecentAsks() {
  const asks = useTerminal((s) => s.recentAsks);
  // Clearing deletes every saved answer, so it takes a second click.
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) return;
    const id = setTimeout(() => setConfirming(false), 3000);
    return () => clearTimeout(id);
  }, [confirming]);

  const clear = () => {
    if (!confirming) return setConfirming(true);
    setConfirming(false);
    clearAsks().catch(report);
  };

  return (
    <div className={styles.section}>
      <div className={styles.headingRow}>
        <div className={styles.heading}>Recent asks</div>
        {asks.length > 0 && (
          <button className={styles.clear} onClick={clear}>
            {confirming ? "Clear all?" : "Clear all"}
          </button>
        )}
      </div>
      {asks.length === 0 && (
        <div className={styles.empty}>Questions you ask the AI show up here</div>
      )}
      {asks.map((ask) => (
        <div key={ask.id} className={styles.row}>
          <button className={styles.item} title={ask.label} onClick={() => openAsk(ask.id)}>
            {ask.label}
          </button>
          <button
            aria-label={`Delete ${ask.label}`}
            className={styles.icon}
            onClick={() => deleteAsk(ask.id).catch(report)}
          >
            <CloseIcon />
          </button>
        </div>
      ))}
    </div>
  );
}

function Workflows() {
  const workflows = useTerminal((s) => s.workflows);
  const edit = useTerminal((s) => s.setEditingWorkflow);
  return (
    <div className={styles.section}>
      <div className={styles.headingRow}>
        <div className={styles.heading}>Workflows</div>
        <button aria-label="New workflow" className={styles.icon} onClick={() => newWorkflow()}>
          <PlusIcon size={13} />
        </button>
      </div>
      {workflows.length === 0 && (
        <div className={styles.empty}>Select commands and save them, or press + to write one</div>
      )}
      {workflows.map((w) => (
        <div key={w.id} className={styles.row}>
          <button
            className={styles.item}
            title={w.commands.join("\n")}
            onClick={() => startWorkflow(w)}
          >
            {w.name}
          </button>
          <button aria-label={`Edit ${w.name}`} className={styles.icon} onClick={() => edit(w)}>
            <EditIcon />
          </button>
        </div>
      ))}
    </div>
  );
}

export function Sidebar() {
  const ai = useTerminal((s) => s.ai);
  const setSettingsOpen = useTerminal((s) => s.setSettingsOpen);
  const provider = ai?.settings.provider;

  return (
    <nav aria-label="Sessions and workflows" className={styles.sidebar}>
      <Workflows />
      <RecentAsks />
      <div className={styles.spacer} />
      <button className={styles.model} onClick={() => setSettingsOpen(true)}>
        AI model{" "}
        <span className={styles.modelValue}>{provider ? providerLabel(provider) : "…"}</span>
      </button>
    </nav>
  );
}
