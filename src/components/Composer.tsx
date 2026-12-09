import { useEffect, useRef, type KeyboardEvent } from "react";
import { selectActiveTab, useTerminal } from "../state/terminal";
import { restartSession, runCommand, sendInput } from "../terminal/sessions";
import type { InputMode, SessionStatus } from "../types";
import styles from "./Composer.module.css";
import { ArrowIcon } from "./icons";

const MODES: { mode: InputMode; label: string }[] = [
  { mode: "cmd", label: "Command" },
  { mode: "ask", label: "Ask AI" },
];

const PLACEHOLDER: Record<SessionStatus, string> = {
  starting: "Starting shell…",
  ready: "",
  running: "Type input for the running command…",
  exited: "Shell exited. Press Enter to start a new one.",
};

const HINT: Record<SessionStatus, string> = {
  starting: "",
  ready: "Tab accepts suggestion · Shift-Enter adds a line · ⌘I asks AI about the last block",
  running: "Enter sends input · Ctrl-C interrupts",
  exited: "",
};

export function Composer() {
  const tab = useTerminal(selectActiveTab);
  const mode = useTerminal((s) => s.mode);
  const input = useTerminal((s) => s.input);
  const suggestion = useTerminal((s) => s.suggestion);
  const setMode = useTerminal((s) => s.setMode);
  const setInput = useTerminal((s) => s.setInput);
  const acceptSuggestion = useTerminal((s) => s.acceptSuggestion);
  const dismissSuggestion = useTerminal((s) => s.dismissSuggestion);
  const historyPrev = useTerminal((s) => s.historyPrev);
  const historyNext = useTerminal((s) => s.historyNext);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { status } = tab;

  // Keep the composer focused across tab switches and when commands finish.
  useEffect(() => inputRef.current?.focus(), [tab.id, status]);

  const submit = () => {
    if (mode === "ask") return; // Ask AI arrives in Phase 2.
    if (status === "exited") return restartSession(tab.id);
    if (status === "running") {
      sendInput(tab.id, input + "\r");
      setInput("");
    } else if (status === "ready" && input.trim()) {
      runCommand(tab.id, input);
      setInput("");
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const { selectionStart, selectionEnd, value } = e.currentTarget;
    // History only takes over the arrows at the edges of a multi-line command.
    const onFirstLine = !value.slice(0, selectionStart).includes("\n");
    const onLastLine = !value.slice(selectionEnd).includes("\n");
    const browsing = status === "ready" && mode === "cmd";

    if (e.nativeEvent.isComposing) return;
    if (e.ctrlKey && e.key === "c") {
      e.preventDefault();
      if (status === "running") sendInput(tab.id, "\x03");
      else setInput("");
    } else if (e.ctrlKey && e.key === "d" && status === "running" && !input) {
      e.preventDefault();
      sendInput(tab.id, "\x04");
    } else if (e.key === "Tab" && suggestion) {
      e.preventDefault();
      acceptSuggestion();
    } else if (e.key === "Escape" && suggestion) {
      dismissSuggestion();
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    } else if (e.key === "ArrowUp" && browsing && onFirstLine) {
      e.preventDefault();
      historyPrev();
    } else if (e.key === "ArrowDown" && browsing && onLastLine) {
      e.preventDefault();
      historyNext();
    }
  };

  const context = tab.context;
  const git = context?.git;
  const placeholder = mode === "ask" ? "Ask anything about your terminal…" : PLACEHOLDER[status];

  return (
    <div className={styles.composer}>
      {context && (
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
      )}

      <div className={styles.field}>
        <label htmlFor="cmd" className="sr-only">
          Command or question
        </label>
        {/* Mirrors the typed text invisibly: sizes the box and places the ghost suggestion.
            The trailing space keeps a final empty line from collapsing. */}
        <div aria-hidden="true" className={styles.ghost}>
          <span className={styles.mirror}>{input}</span>
          {suggestion}{" "}
        </div>
        <textarea
          id="cmd"
          ref={inputRef}
          rows={1}
          className={styles.input}
          value={input}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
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
        <span className={styles.hint}>{HINT[status]}</span>
        <div className={styles.spacer} />
        <button
          aria-label="Run"
          className={styles.run}
          disabled={status === "starting"}
          onClick={submit}
        >
          <ArrowIcon />
        </button>
      </div>
    </div>
  );
}
