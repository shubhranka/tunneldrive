import type { CSSProperties } from "react";
import styles from "./App.module.css";
import { Block } from "./components/Block";
import { Composer } from "./components/Composer";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { selectActiveTab, useTerminal } from "./state/terminal";

export default function App() {
  const tab = useTerminal(selectActiveTab);
  const accent = useTerminal((s) => s.accent);

  return (
    <div className={styles.app} style={{ "--accent": accent } as CSSProperties}>
      <TabBar />
      <div className={styles.body}>
        <Sidebar />
        <main className={styles.main}>
          <div className={styles.blocks}>
            {tab.blocks.map((block) => (
              <Block key={block.id} block={block} />
            ))}
          </div>
          <Composer />
        </main>
      </div>
    </div>
  );
}
