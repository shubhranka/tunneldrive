import type { KeyboardEvent } from "react";
import { useTerminal } from "../state/terminal";
import type { InputMode } from "../types";
import styles from "./Composer.module.css";
import { ArrowIcon } from "./icons";

const MODES: { mode: InputMode; label: string }[] = [
  { mode: "cmd", label: "Command" },
  { mode: "ask", label: "Ask AI" },
];

export function Composer() {
  const context = useTerminal((s) => s.context);
  const mode = useTerminal((s) => s.mode);
  const input = useTerminal((s) => s.input);
  const suggestion = useTerminal((s) => s.suggestion);
  const setMode = useTerminal((s) => s.setMode);
  const setInput = useTerminal((s) => s.setInput);
  const acceptSuggestion = useTerminal((s) => s.acceptSuggestion);
  const dismissSuggestion = useTerminal((s) => s.dismissSuggestion);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!suggestion) return;
    if (e.key === "Tab") {
      e.preventDefault();
      acceptSuggestion();
    } else if (e.key === "Escape") {
      dismissSuggestion();
    }
  };

  const git = context.git;

  return (
    <div className={styles.composer}>
      <div className={styles.chips}>
        <span className={`${styles.chip} ${styles.cwd}`}>{context.cwd}</span>
        {git && (
          <span className={styles.chip}>
            {git.branch}
            {git.dirty > 0 && ` ●${git.dirty}`}
          </span>
        )}
        {context.runtime && <span className={styles.chip}>{context.runtime}</span>}
      </div>

      <div className={styles.field}>
        <label htmlFor="cmd" className="sr-only">
          Command or question
        </label>
        {/* Mirrors the typed text invisibly so the ghost suggestion lines up after it. */}
        <div aria-hidden="true" className={styles.ghost}>
          <span className={styles.mirror}>{input}</span>
          {suggestion}
        </div>
        <input
          id="cmd"
          className={styles.input}
          value={input}
          placeholder={mode === "ask" ? "Ask anything about your terminal…" : ""}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>

      <div className={styles.footer}>
        <div role="group" aria-label="Input mode" className={styles.toggle}>
          {MODES.map(({ mode: m, label }) => (
            <button
              key={m}
              aria-pressed={mode === m}
              className={mode === m ? `${styles.mode} ${styles.modeOn}` : styles.mode}
              onClick={() => setMode(m)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className={styles.hint}>
          Tab accepts suggestion · ⌘I asks AI about the last block
        </span>
        <div className={styles.spacer} />
        <button aria-label="Run" className={styles.run}>
          <ArrowIcon />
        </button>
      </div>
    </div>
  );
}
