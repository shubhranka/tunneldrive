import { providerLabel } from "../lib/providers";
import { useTerminal } from "../state/terminal";
import { openAsk } from "../terminal/ai";
import type { SidebarItem } from "../types";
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

export function Sidebar() {
  const workflows = useTerminal((s) => s.workflows);
  const recentAsks = useTerminal((s) => s.recentAsks);
  const ai = useTerminal((s) => s.ai);
  const setSettingsOpen = useTerminal((s) => s.setSettingsOpen);
  const provider = ai?.settings.provider;

  return (
    <nav aria-label="Sessions and workflows" className={styles.sidebar}>
      <Section title="Workflows" items={workflows} empty="No saved workflows yet" />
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
