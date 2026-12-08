import { useTerminal } from "../state/terminal";
import type { SidebarItem } from "../types";
import styles from "./Sidebar.module.css";

function Section({ title, items }: { title: string; items: SidebarItem[] }) {
  return (
    <div className={styles.section}>
      <div className={styles.heading}>{title}</div>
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
      <Section title="Workflows" items={workflows} />
      <Section title="Recent asks" items={recentAsks} />
      <div className={styles.spacer} />
      <button className={styles.model}>
        AI model <span className={styles.modelValue}>{aiModel}</span>
      </button>
    </nav>
  );
}
