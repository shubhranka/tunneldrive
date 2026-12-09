import { useEffect, useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";
import styles from "./App.module.css";
import { Block } from "./components/Block";
import { Composer } from "./components/Composer";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { selectActiveTab, useTerminal } from "./state/terminal";
import { AltScreen } from "./terminal/AltScreen";
import { startSession } from "./terminal/sessions";
import { useTerminalSize } from "./terminal/useTerminalSize";

/** Scrolls to the newest output unless the user has scrolled up to read. */
function useStickToBottom(ref: RefObject<HTMLElement | null>, mounted: boolean, content: unknown) {
  const stuck = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    stuck.current = true;
    const onScroll = () => {
      stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    };
    el.addEventListener("scroll", onScroll);
    return () => el.removeEventListener("scroll", onScroll);
  }, [ref, mounted]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [ref, content]);
}

export default function App() {
  const tabs = useTerminal((s) => s.tabs);
  const tab = useTerminal(selectActiveTab);
  const accent = useTerminal((s) => s.accent);
  const mainRef = useRef<HTMLElement>(null);
  const blocksRef = useRef<HTMLDivElement>(null);
  // The block list is swapped out while a full-screen program runs.
  const showBlocks = !tab.altScreen;

  useEffect(() => {
    tabs.filter((t) => t.status === "starting").forEach((t) => startSession(t.id));
  }, [tabs]);
  useTerminalSize(mainRef);
  useStickToBottom(blocksRef, showBlocks, tab.blocks);

  return (
    <div className={styles.app} style={{ "--accent": accent } as CSSProperties}>
      <TabBar />
      <div className={styles.body}>
        <Sidebar />
        <main ref={mainRef} className={styles.main}>
          {showBlocks ? (
            <>
              <div ref={blocksRef} className={styles.blocks}>
                {tab.blocks.map((block) => (
                  <Block
                    key={block.id}
                    block={block}
                    tabId={tab.id}
                    canRerun={tab.status === "ready"}
                  />
                ))}
              </div>
              <Composer />
            </>
          ) : (
            <AltScreen key={tab.id} tabId={tab.id} />
          )}
        </main>
      </div>
    </div>
  );
}
