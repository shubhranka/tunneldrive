import { useEffect, useRef, type KeyboardEvent } from "react";
import { selectActiveTab, useTerminal } from "../state/terminal";
import { startAgent } from "../terminal/agent";
import { askAi } from "../terminal/ai";
import { completePath } from "../terminal/complete";
import { restartSession, runCommand, sendInput } from "../terminal/sessions";
import { dismissSuggestion, suggestFor } from "../terminal/suggest";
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

/** Asked when ⌘I attaches a command and Enter is pressed without a question. */
export const EXPLAIN_QUESTION = "What happened here? If something went wrong, how do I fix it?";

/** The agent's task when ⌘I attaches a command and ⌘Enter is pressed without text. */
export const FIX_TASK = "Fix what went wrong with this command.";

const ASK_HINT = "Enter asks · ⌘Enter lets the agent do it · ⌘I attaches the last command";

const HINT: Record<SessionStatus, string> = {
  starting: "",
  ready: "Tab completes · Shift-Enter adds a line · ⌘I asks AI about the last block",
  running: "Enter sends input · Ctrl-C interrupts",
  exited: "",
};

export function Composer() {
  const tab = useTerminal(selectActiveTab);
  const mode = useTerminal((s) => s.mode);
  const input = useTerminal((s) => s.input);
  const suggestion = useTerminal((s) => s.suggestion);
  const completions = useTerminal((s) => s.completions);
  const setMode = useTerminal((s) => s.setMode);
  const setInput = useTerminal((s) => s.setInput);
  const acceptSuggestion = useTerminal((s) => s.acceptSuggestion);
  const historyPrev = useTerminal((s) => s.historyPrev);
  const historyNext = useTerminal((s) => s.historyNext);
  const attachment = useTerminal((s) => s.attachment);
  const setAttachment = useTerminal((s) => s.setAttachment);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { status } = tab;

  // Keep the composer focused across tab switches, mode changes and when commands finish.
  useEffect(() => inputRef.current?.focus(), [tab.id, status, mode, attachment]);

  const attached = tab.blocks.find((b) => b.id === attachment && b.kind === "command");
  const attachedLabel = attached?.kind === "command" ? attached.command : null;

  const ask = () => {
    const question = input.trim() || (attachedLabel ? EXPLAIN_QUESTION : "");
    if (!question) return;
    askAi(tab.id, question, attachedLabel ? attachment : null);
    setInput("");
    setAttachment(null);
    // The answer's commands have Run buttons; the composer goes back to commands.
    setMode("cmd");
  };

  /** ⌘Enter: skip the answer and have the agent do it. */
  const startTask = () => {
    const task = input.trim() || (attachedLabel ? FIX_TASK : "");
    if (!task) return;
    startAgent(tab.id, task, { attachedId: attachedLabel ? attachment : null });
    setInput("");
    setAttachment(null);
    setMode("cmd");
  };

  const submit = () => {
    if (mode === "ask") return ask();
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
    } else if (e.key === "Tab" && !e.shiftKey && browsing && input.trim()) {
      e.preventDefault();
      if (selectionStart !== selectionEnd) return;
      const field = e.currentTarget;
      void completePath(tab.id, selectionStart).then((cursor) => {
        // Setting the text moves the cursor to the end; put it back once rendered.
        if (cursor !== null) {
          requestAnimationFrame(() => field.setSelectionRange(cursor, cursor));
        }
      });
    } else if (e.key === "Escape" && completions.length > 0) {
      useTerminal.setState({ completions: [] });
    } else if (e.key === "Escape" && suggestion) {
      dismissSuggestion();
    } else if (e.key === "Escape" && mode === "ask") {
      if (attachment) setAttachment(null);
      else setMode("cmd");
    } else if (e.key === "Enter" && mode === "ask" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      startTask();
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
  const placeholder =
    mode === "cmd"
      ? PLACEHOLDER[status]
      : attachedLabel
        ? "Ask about this command, or press Enter to explain it"
        : "Ask anything about your terminal…";

  return (
    <div className={styles.composer}>
      {(context || attachedLabel) && (
        <div className={styles.chips}>
          {attachedLabel && (
            <span className={`${styles.chip} ${styles.attached}`}>
              About: {attachedLabel}
              <button
                aria-label="Remove attached command"
                className={styles.unattach}
                onClick={() => setAttachment(null)}
              >
                ×
              </button>
            </span>
          )}
          {context && <span className={`${styles.chip} ${styles.cwd}`}>{context.cwd}</span>}
          {context && git && (
            <span className={styles.chip}>
              {git.branch}
              {git.dirty > 0 && ` ●${git.dirty}`}
            </span>
          )}
          {context?.runtime && <span className={styles.chip}>{context.runtime}</span>}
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
          onChange={(e) => {
            setInput(e.target.value);
            suggestFor(tab.id);
          }}
          onKeyDown={onKeyDown}
        />
      </div>

      {mode === "cmd" && completions.length > 0 && (
        <ul aria-label="Matching files" className={styles.completions}>
          {completions.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      )}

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
        <span className={styles.hint}>{mode === "ask" ? ASK_HINT : HINT[status]}</span>
        <div className={styles.spacer} />
        <button
          aria-label="Run"
          className={styles.run}
          disabled={mode === "cmd" && status === "starting"}
          onClick={submit}
        >
          <ArrowIcon />
        </button>
      </div>
    </div>
  );
}
