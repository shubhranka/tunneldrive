import { providerLabel } from "../lib/providers";
import { useTerminal } from "../state/terminal";
import { openAsk } from "../terminal/ai";
import { newWorkflow, startWorkflow } from "../terminal/workflows";
import type { SidebarItem } from "../types";
import { EditIcon, PlusIcon } from "./icons";
import styles from "./Sidebar.module.css";

type SectionProps = {
  title: string;
  items: SidebarItem[];
  empty: string;
  onOpen?: (id: string) => void;
};

function Section({ title, items, empty, onOpen }: SectionProps) {
  return (
    <div className={styles.section}>
      <div className={styles.heading}>{title}</div>
      {items.length === 0 && <div className={styles.empty}>{empty}</div>}
      {items.map((item) => (
        <button
          key={item.id}
          className={styles.item}
          title={item.label}
          onClick={() => onOpen?.(item.id)}
        >
          {item.label}
        </button>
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
  const recentAsks = useTerminal((s) => s.recentAsks);
  const ai = useTerminal((s) => s.ai);
  const setSettingsOpen = useTerminal((s) => s.setSettingsOpen);
  const provider = ai?.settings.provider;

  return (
    <nav aria-label="Sessions and workflows" className={styles.sidebar}>
      <Workflows />
      <Section
        title="Recent asks"
        items={recentAsks}
        empty="Questions you ask the AI show up here"
        onOpen={openAsk}
      />
      <div className={styles.spacer} />
      <button className={styles.model} onClick={() => setSettingsOpen(true)}>
        AI model{" "}
        <span className={styles.modelValue}>{provider ? providerLabel(provider) : "…"}</span>
      </button>
    </nav>
  );
}
