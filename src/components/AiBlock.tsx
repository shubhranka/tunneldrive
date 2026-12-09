import { memo, useMemo } from "react";
import { parseInline, parseMarkdown, shellCommand, type Segment } from "../lib/markdown";
import { useTerminal } from "../state/terminal";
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

function Code({
  segment,
  tabId,
  canRun,
}: {
  segment: Extract<Segment, { type: "code" }>;
  tabId: string;
  canRun: boolean;
}) {
  const command = shellCommand(segment.lang, segment.code);
  return (
    <div className={command ? `${styles.code} ${styles.command}` : styles.code}>
      <pre className={styles.codeText}>{segment.code}</pre>
      {segment.closed && (
        <div className={styles.codeActions}>
          {command && (
            <>
              <button
                className={styles.run}
                disabled={!canRun}
                title={canRun ? "Run in this tab" : "Wait for the current command to finish"}
                onClick={() => runCommand(tabId, command)}
              >
                Run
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
          <SparkIcon size={14} />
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
        {block.model && <span className={styles.model}>{block.model}</span>}
      </div>

      {segments.map((seg, i) =>
        seg.type === "text" ? (
          <Prose key={i} text={seg.text} />
        ) : (
          <Code key={i} segment={seg} tabId={tabId} canRun={canRun} />
        ),
      )}
      {streaming && !block.answer && <div className={styles.note}>Thinking…</div>}
      {block.status === "cancelled" && <div className={styles.note}>Stopped.</div>}
      {block.error && (
        <p role="alert" className={styles.error}>
          {block.error}
        </p>
      )}
    </section>
  );
});
