import { memo, useMemo } from "react";
import { parseInline, parseMarkdown, shellCommand, type Segment } from "../lib/markdown";
import { useTerminal } from "../state/terminal";
import { startAgent } from "../terminal/agent";
import { cancelAsk } from "../terminal/ai";
import { runCommand } from "../terminal/sessions";
import type { AiBlock as AiBlockData } from "../types";
import styles from "./AiBlock.module.css";
import blockStyles from "./Block.module.css";
import { CopyButton } from "./Block";
import { SparkIcon } from "./icons";

type Props = {
  block: AiBlockData;
  tabId: string;
  /** The shell is at a prompt, so a suggested command can run. */
  canRun: boolean;
};

function InlineText({ text }: { text: string }) {
  return parseInline(text).map((part, i) =>
    part.type === "code" ? (
      <code key={i} className={styles.inlineCode}>
        {part.text}
      </code>
    ) : part.type === "bold" ? (
      <strong key={i}>{part.text}</strong>
    ) : (
      part.text
    ),
  );
}

function Prose({ text }: { text: string }) {
  return text.split(/\n\s*\n/).map((para, i) => (
    <p key={i} className={styles.prose}>
      <InlineText text={para.replace(/^#{1,6}\s+/gm, "").replace(/^(\s*)[-*]\s+/gm, "$1• ")} />
    </p>
  ));
}

function insertCommand(command: string) {
  const { setMode, setInput } = useTerminal.getState();
  setMode("cmd");
  setInput(command);
  document.getElementById("cmd")?.focus();
}

type RunState =
  | { state: "none" }
  | { state: "starting" }
  | { state: "running" | "done"; blockId: string; exitCode: number | null };

/** The latest run of a suggested command, found by the source tag on its block. */
function useRunState(tabId: string, source: string): RunState {
  // Returns a string so the selector result compares by value.
  const key = useTerminal((s) => {
    const tab = s.tabs.find((t) => t.id === tabId);
    if (!tab) return "";
    if (tab.pendingSource === source) return "starting";
    for (let i = tab.blocks.length - 1; i >= 0; i--) {
      const b = tab.blocks[i];
      if (b.kind === "command" && b.source === source) return `${b.id}|${b.exitCode ?? ""}`;
    }
    return "";
  });
  if (!key) return { state: "none" };
  if (key === "starting") return { state: "starting" };
  const [blockId, exit] = key.split("|");
  return exit === ""
    ? { state: "running", blockId, exitCode: null }
    : { state: "done", blockId, exitCode: Number(exit) };
}

function RunStatus({ run }: { run: RunState }) {
  if (run.state === "none") return null;
  if (run.state === "starting") return <span className={styles.status}>Starting…</span>;
  const show = () =>
    document.getElementById(`block-${run.blockId}`)?.scrollIntoView?.({ block: "nearest" });
  const [text, tone] =
    run.state === "running"
      ? ["Running…", ""]
      : run.exitCode === 0
        ? ["✓ Ran", styles.ok]
        : [`✗ Exit ${run.exitCode}`, styles.failed];
  return (
    <button className={`${styles.status} ${tone}`} title="Show the command's output" onClick={show}>
      {text}
    </button>
  );
}

function Code({
  segment,
  source,
  tabId,
  canRun,
}: {
  segment: Extract<Segment, { type: "code" }>;
  /** Identifies this suggestion, so its runs can be found. */
  source: string;
  tabId: string;
  canRun: boolean;
}) {
  const command = shellCommand(segment.lang, segment.code);
  const run = useRunState(tabId, source);
  return (
    <div className={command ? `${styles.code} ${styles.command}` : styles.code}>
      <pre className={styles.codeText}>{segment.code}</pre>
      {segment.closed && (
        <div className={styles.codeActions}>
          {command && (
            <>
              <RunStatus run={run} />
              <button
                className={styles.run}
                disabled={!canRun}
                title={canRun ? "Run in this tab" : "Wait for the current command to finish"}
                onClick={() => runCommand(tabId, command, source)}
              >
                {run.state === "none" ? "Run" : "Run again"}
              </button>
              <button className={styles.secondary} onClick={() => insertCommand(command)}>
                Edit
              </button>
            </>
          )}
          <CopyButton label="Copy" text={() => command ?? segment.code} />
        </div>
      )}
    </div>
  );
}

export const AiBlock = memo(function AiBlock({ block, tabId, canRun }: Props) {
  const segments = useMemo(() => parseMarkdown(block.answer), [block.answer]);
  const streaming = block.status === "streaming";

  return (
    <section aria-label={`AI answer: ${block.question}`} className={styles.card}>
      <div className={styles.meta}>
        <span className={styles.icon}>
          {streaming ? (
            <span className={styles.spinner} aria-hidden="true" />
          ) : (
            <SparkIcon size={14} />
          )}
        </span>
        <span className={styles.question}>{block.question}</span>
        {block.contextLabel && <span className={styles.about}>about {block.contextLabel}</span>}
        <div className={blockStyles.spacer} />
        {block.status === "done" && block.answer && (
          <div className={styles.actions}>
            <CopyButton label="Copy answer" text={() => block.answer} />
          </div>
        )}
        {streaming && (
          <button className={styles.stop} onClick={() => cancelAsk(tabId, block.id)}>
            Stop
          </button>
        )}
        {block.model && (
          <span className={styles.model}>
            {block.model}
            {!!block.hidden && ` · ${block.hidden} secret${block.hidden === 1 ? "" : "s"} hidden`}
          </span>
        )}
      </div>

      {segments.map((seg, i) =>
        seg.type === "text" ? (
          <Prose key={i} text={seg.text} />
        ) : (
          <Code key={i} segment={seg} source={`${block.id}:${i}`} tabId={tabId} canRun={canRun} />
        ),
      )}
      {streaming && !block.answer && (
        <div role="status" aria-label="Thinking" className={styles.typing}>
          <span />
          <span />
          <span />
        </div>
      )}
      {block.status === "cancelled" && <div className={styles.note}>Stopped.</div>}
      {block.error && (
        <p role="alert" className={styles.error}>
          {block.error}
        </p>
      )}
      {block.status === "done" && block.answer && (
        <div className={styles.handoff}>
          <button
            className={styles.secondary}
            title="Start an agent task from this question; each step asks before it runs"
            onClick={() => startAgent(tabId, block.question, { answer: block.answer })}
          >
            <SparkIcon size={13} />
            Do it for me
          </button>
        </div>
      )}
    </section>
  );
});
