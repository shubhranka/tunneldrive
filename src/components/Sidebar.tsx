import { useTerminal } from "../state/terminal";
import type { SidebarItem } from "../types";
import styles from "./Sidebar.module.css";

type SectionProps = { title: string; items: SidebarItem[]; empty: string };

function Section({ title, items, empty }: SectionProps) {
  return (
    <div className={styles.section}>
      <div className={styles.heading}>{title}</div>
      {items.length === 0 && <div className={styles.empty}>{empty}</div>}
      {items.map((item) => (
        <button key={item.id} className={styles.item}>
          {item.label}
        </button>
      ))}
    </div>
  );
}

export function Sidebar() {
  const workflows = useTerminal((s) => s.workflows);
  const recentAsks = useTerminal((s) => s.recentAsks);
  const aiModel = useTerminal((s) => s.aiModel);

  return (
    <nav aria-label="Sessions and workflows" className={styles.sidebar}>
      <Section title="Workflows" items={workflows} empty="No saved workflows yet" />
      <Section
        title="Recent asks"
        items={recentAsks}
        empty="Questions you ask the AI show up here"
      />
      <div className={styles.spacer} />
      <button className={styles.model}>
        AI model <span className={styles.modelValue}>{aiModel}</span>
      </button>
    </nav>
  );
}
