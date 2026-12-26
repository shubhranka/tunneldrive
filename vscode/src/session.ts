// One TunnelDrive terminal: a shell in the sidecar, drawn as text in a VS Code
// terminal. TunnelDrive owns the input line (history, ghost text, `? question`
// for the AI); while a command runs, keys go straight to the shell.

import { randomUUID } from "node:crypto";
import {
  MAX_STEPS,
  SKIPPED,
  commandResult,
  editResult,
  isRisky,
  stepMessage,
  taskMessage,
} from "./agent.ts";
import {
  accent,
  bracketedPaste,
  clearScreen,
  clearToEnd,
  dim,
  fit,
  plainOutput,
  up,
} from "./ansi.ts";
import { buildContext, historySuggestion, suggestContext, type Block } from "./context.ts";
import { LineEditor, tokenize } from "./editor.ts";
import {
  aiUsable,
  hiddenNote,
  type AgentAction,
  type AgentEvent,
  type AgentStepResult,
  type AiEvent,
  type ChatMessage,
  type Completion,
  type ContextChips,
  type Cwd,
  type FixEvent,
  type PtyEvent,
  type SettingsView,
  type ShellKind,
  type SuggestedFix,
  type SuggestEvent,
} from "./protocol.ts";
import {
  AnswerWriter,
  agentStep,
  approvalKeys,
  errorLine,
  fixAction,
  fixCard,
  matchList,
  note,
  prompt,
  rowsOf,
  shellCommands,
  statusLine,
} from "./render.ts";
import type { Sidecar } from "./sidecar.ts";

export type SidecarLike = Pick<Sidecar, "call" | "openChannel" | "closeChannels">;

export type SessionHost = {
  sidecar(): Promise<SidecarLike>;
  /** The AI settings, as last loaded. */
  settings(): SettingsView | undefined;
  write(data: string): void;
  /** Offers to set up the AI, when asked to use it before it's ready. */
  setUpAi?(): void;
  /** Closes the terminal. */
  close(): void;
  /** Where the shell starts; the home folder when unset. */
  cwd?: string;
};

/** Ctrl-C, kill, terminate and stop: the user ended it, nothing to fix. */
const SIGNAL_EXITS = new Set([130, 137, 143, 146, 148]);
const OUTPUT_CAP = 64_000;
const KEPT_BLOCKS = 20;
const HISTORY_LOADED = 1000;
const MENTIONS_CHARS = 20_000;
/** Wait after a failure, so a burst of failures only asks about the last one. */
const FIX_DELAY_MS = 600;
const SUGGEST_DELAY_MS = 300;

type Phase = "starting" | "idle" | "running" | "asking" | "agent" | "exited";

type AgentRun = {
  /** The task and every step and result so far; the model gets all of it each step. */
  messages: ChatMessage[];
  steps: number;
  autoRun: boolean;
  headerShown: boolean;
  /** The model request in flight. */
  request?: { id: string; close: () => void };
  /** A step waiting for Enter, or a failed request to retry. */
  pending?: { action: AgentAction | "retry"; risky: boolean };
  /** "thinking…" or the approval keys are on screen (one row, no newline). */
  status: boolean;
};

type FixState =
  { block: Block; status: "loading" } | { block: Block; status: "ready"; fix: SuggestedFix };

export class TerminalSession {
  readonly id = randomUUID();

  private readonly host: SessionHost;
  private readonly editor = new LineEditor();
  private phase: Phase = "starting";
  private cols = 80;
  private rows = 24;
  /** The fix card, while it's still right above the input line and can be erased. */
  private card: { rows: number; cols: number } | undefined;
  private sidecar: SidecarLike | undefined;
  private shellChannel: number | undefined;
  private shell: ShellKind = "other";
  private cwd: Cwd | undefined;
  private chips: ContextChips | undefined;
  private blocks: Block[] = [];
  private current: Block | undefined;
  private nextBlock = 1;
  /** The last character written by the running command, to end its output on a new line. */
  private lastChar = "\n";
  private lastFailed = false;
  private fix: FixState | undefined;
  private fixTimer: ReturnType<typeof setTimeout> | undefined;
  /** A command from the last AI answer; Tab on an empty line inserts it. */
  private answerCommand: string | undefined;
  private ask: { id: string; writer: AnswerWriter; close: () => void } | undefined;
  private agent: AgentRun | undefined;
  private suggest: { id: string; close?: () => void } | undefined;
  private suggestTimer: ReturnType<typeof setTimeout> | undefined;
  private backup: string | undefined;
  private closeOnKey = false;

  constructor(host: SessionHost) {
    this.host = host;
  }

  get running(): boolean {
    return this.phase !== "exited";
  }

  async open(cols: number, rows: number): Promise<void> {
    this.cols = cols;
    this.rows = rows;
    this.host.write(note("TunnelDrive · ? asks the AI · ?? does a task · ⇥ takes a suggestion"));
    try {
      const sidecar = await this.host.sidecar();
      this.sidecar = sidecar;
      this.editor.history = await sidecar.call<string[]>("history_load", {
        limit: HISTORY_LOADED,
      });
      this.shellChannel = sidecar.openChannel((events) => this.onEvents(events as PtyEvent[]));
      this.shell = await sidecar.call<ShellKind>(
        "pty_spawn",
        { sessionId: this.id, cols, rows, cwd: this.host.cwd ?? null },
        this.shellChannel,
      );
    } catch (error) {
      this.host.write(errorLine(`Couldn't start the shell: ${message(error)}`));
      this.end();
    }
  }

  setDimensions(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.card = undefined;
    this.call("pty_resize", { sessionId: this.id, cols, rows });
    this.draw();
  }

  handleInput(data: string): void {
    if (this.phase === "exited") {
      if (this.closeOnKey) this.host.close();
      return;
    }
    let toShell = "";
    for (const key of tokenize(data)) {
      if (this.phase === "running") toShell += key;
      else if (this.phase === "asking") {
        if (key === "\x03" || key === "\x1b") this.stopAsk();
      } else if (this.phase === "agent") this.onAgentKey(key);
      else if (this.phase === "idle") this.onKey(key);
    }
    if (toShell) this.call("pty_write", { sessionId: this.id, data: toShell });
  }

  /** The sidecar went away and took the shell with it. */
  backendStopped(): void {
    if (this.phase === "exited") return;
    this.host.write(
      "\r\n" +
        errorLine("The TunnelDrive backend stopped, so this shell ended. Press any key to close."),
    );
    this.closeOnKey = true;
    this.end();
  }

  /** Restores the files the last applied fix changed. */
  async undoFix(): Promise<string> {
    if (!this.backup) return "No fix to undo in this terminal.";
    const backup = this.backup;
    this.backup = undefined;
    try {
      await this.sidecar!.call("fix_undo", { backup });
      this.insertAbove(note("↺ Fix undone"));
      return "Fix undone.";
    } catch (error) {
      return `Couldn't undo the fix: ${message(error)}`;
    }
  }

  /** The terminal was closed. */
  dispose(): void {
    if (this.phase !== "exited") this.call("pty_kill", { sessionId: this.id });
    this.end();
  }

  // --- Shell events -----------------------------------------------------------

  private onEvents(events: PtyEvent[]): void {
    for (const event of events) {
      switch (event.type) {
        case "output":
          if (this.current) {
            const output = this.current.output + event.data;
            this.current.output = output.length > OUTPUT_CAP ? output.slice(-OUTPUT_CAP) : output;
          }
          this.host.write(event.data);
          this.lastChar = event.data.at(-1) ?? this.lastChar;
          break;
        case "commandStart":
          // A command TunnelDrive didn't send (e.g. from a key binding).
          this.current ??= this.startBlock(event.command ?? "");
          if (event.command) this.current.command = event.command;
          if (event.cwd) this.current.cwd = event.cwd.path;
          this.phase = "running";
          break;
        case "commandEnd":
          if (this.current) this.current.exitCode = event.exitCode;
          break;
        case "prompt":
          this.cwd = event.cwd ?? this.cwd;
          this.onPrompt();
          break;
        case "altScreen":
          break;
        case "exit":
          this.end();
          this.host.close();
          break;
      }
    }
  }

  private onPrompt(): void {
    const finished = this.current;
    this.current = undefined;
    if (finished) {
      if (this.lastChar !== "\n") this.host.write("\r\n");
      this.host.write(statusLine(finished.exitCode, Date.now() - finished.startedAt));
      this.lastFailed = finished.exitCode !== null && finished.exitCode !== 0;
      this.blocks = [...this.blocks, finished].slice(-KEPT_BLOCKS);
      if (this.lastFailed && !finished.fromAgent) this.scheduleFix(finished);
    }
    this.host.write(bracketedPaste(true));
    this.refreshChips();
    if (finished?.fromAgent && this.agent) return this.agentCommandDone(finished);
    this.phase = "idle";
    this.draw();
  }

  private refreshChips(): void {
    if (!this.cwd) return;
    this.sidecar
      ?.call<ContextChips>("shell_context", { sessionId: this.id, cwd: this.cwd.path })
      .then((chips) => {
        this.chips = chips;
        this.draw();
      })
      .catch(() => {});
  }

  // --- The input line ---------------------------------------------------------

  private promptText(): string {
    return prompt(this.cwd?.display ?? "", this.chips, this.lastFailed);
  }

  /** Dim text after the cursor on an empty line. */
  private hint(): string {
    if (this.fix?.status === "loading") return "✦ looking for a fix…";
    if (this.fix?.status === "ready") {
      const action = fixAction(this.fix.fix);
      return action ? `⇥ ${action}` : "";
    }
    return this.answerCommand ? `⇥ ${this.answerCommand.split("\n")[0]}` : "";
  }

  private draw(): void {
    if (this.phase === "idle") {
      this.host.write(this.editor.render(this.promptText(), this.cols, this.hint()));
    }
  }

  /** Prints above the input line, then redraws it. `card` marks the fix card, so Esc can erase it. */
  private insertAbove(text: string, card = false): void {
    this.card = undefined;
    if (this.phase !== "idle") return this.host.write(text);
    this.host.write(this.editor.erase() + text);
    if (card) this.card = { rows: rowsOf(text, this.cols), cols: this.cols };
    this.draw();
  }

  /**
   * Erases the fix card if nothing has been printed since. A resize re-wraps
   * its lines, and a card taller than the screen has scrolled partly away, so
   * those stay.
   */
  private eraseCard(): void {
    const card = this.card;
    this.card = undefined;
    if (!card || card.cols !== this.cols || card.rows >= this.rows) return;
    this.host.write(this.editor.erase() + up(card.rows) + "\r" + clearToEnd);
  }

  private onKey(key: string): void {
    switch (this.editor.handle(key)) {
      case "edit":
        this.updateGhost();
        this.draw();
        break;
      case "submit":
        this.submit();
        break;
      case "interrupt":
        this.card = undefined;
        this.cancelSuggest();
        this.host.write(this.editor.finish(this.promptText(), this.cols));
        this.editor.reset();
        this.draw();
        break;
      case "eof":
        this.call("pty_write", { sessionId: this.id, data: "\x04" });
        break;
      case "clear":
        this.host.write(clearScreen);
        this.card = undefined;
        this.editor.erase();
        this.draw();
        break;
      case "tab":
        // The fix and the answer's command are only offered on an empty line.
        if (this.editor.buffer) {
          void this.completePath();
        } else if (this.fix?.status === "ready" && fixAction(this.fix.fix)) {
          void this.applyFix();
        } else if (this.answerCommand) {
          this.editor.buffer = this.answerCommand;
          this.editor.cursor = this.answerCommand.length;
          this.draw();
        }
        break;
      case "escape":
        if (this.fix?.status === "ready") this.eraseCard();
        if (this.fix) this.dismissFix();
        else this.answerCommand = undefined;
        this.editor.ghost = "";
        this.cancelSuggest();
        this.draw();
        break;
    }
  }

  /** Completes the file or folder name before the cursor, or lists the matches. */
  private async completePath(): Promise<void> {
    const { buffer, cursor } = this.editor;
    if (!this.cwd || buffer.trimStart().startsWith("?")) return;
    const input = buffer.slice(0, cursor);
    const done = await this.sidecar
      ?.call<Completion | null>("path_complete", { input, cwd: this.cwd.path })
      .catch(() => null);
    // Dropped if the line changed meanwhile.
    if (!done || this.phase !== "idle") return;
    if (this.editor.buffer !== buffer || this.editor.cursor !== cursor) return;
    if (done.input !== input) {
      this.editor.buffer = done.input + buffer.slice(cursor);
      this.editor.cursor = done.input.length;
      this.updateGhost();
      this.draw();
    } else if (done.matches.length > 1) {
      this.insertAbove(matchList(done.matches, this.cols));
    }
  }

  private submit(): void {
    const text = this.editor.buffer;
    this.card = undefined;
    this.cancelSuggest();
    this.host.write(this.editor.finish(this.promptText(), this.cols));
    this.editor.reset();
    const trimmed = text.trim();
    if (!trimmed) return this.draw();
    if (trimmed.startsWith("??")) return this.startAgent(trimmed.slice(2).trim());
    if (trimmed.startsWith("?")) return this.startAsk(trimmed.slice(1).trim());
    this.run(text);
  }

  private startBlock(command: string): Block {
    this.lastChar = "\n";
    return {
      id: this.nextBlock++,
      command,
      cwd: this.cwd?.path ?? "",
      output: "",
      exitCode: null,
      startedAt: Date.now(),
    };
  }

  private run(command: string, fromAgent = false): void {
    this.card = undefined;
    this.dismissFix();
    this.answerCommand = undefined;
    const history = this.editor.history;
    if (history[history.length - 1] !== command) history.push(command);
    this.call("history_add", { command });
    this.current = this.startBlock(command);
    if (fromAgent) this.current.fromAgent = true;
    this.phase = "running";
    this.host.write(bracketedPaste(false));
    // Bracketed paste makes zsh and fish insert the text literally, so tabs and
    // newlines don't trigger completion or run early. bash 3.2 lacks it.
    const literal = this.shell === "zsh" || this.shell === "fish";
    const data = (literal ? `\x1b[200~${command}\x1b[201~` : command) + "\r";
    this.call("pty_write", { sessionId: this.id, data });
  }

  // --- Autosuggest ------------------------------------------------------------

  private updateGhost(): void {
    this.cancelSuggest();
    const input = this.editor.buffer;
    this.editor.ghost = historySuggestion(input, this.editor.history);
    const view = this.host.settings();
    if (
      this.editor.ghost ||
      !view?.settings.autosuggest ||
      view.settings.manualOnly ||
      !aiUsable(view) ||
      input.includes("\n") ||
      input.trim().length < 2 ||
      input.trimStart().startsWith("?") ||
      this.editor.cursor !== input.length
    ) {
      return;
    }
    this.suggestTimer = setTimeout(() => {
      const id = `suggest-${randomUUID()}`;
      const suggest: { id: string; close?: () => void } = { id };
      this.suggest = suggest;
      suggest.close = this.stream<SuggestEvent>(
        "ai_suggest",
        {
          request: {
            id,
            input,
            context: suggestContext(this.chips, this.editor.history),
            cwd: this.cwd?.path,
            sessionId: this.id,
            shell: this.shellArg(),
          },
        },
        (event) => {
          suggest.close?.();
          if (this.suggest !== suggest) return;
          this.suggest = undefined;
          if (event.type === "done" && event.suggestion && this.editor.buffer === input) {
            this.editor.ghost = event.suggestion;
            this.draw();
          }
        },
      );
    }, SUGGEST_DELAY_MS);
  }

  private cancelSuggest(): void {
    clearTimeout(this.suggestTimer);
    if (this.suggest) {
      this.call("ai_cancel", { id: this.suggest.id });
      this.suggest.close?.();
      this.suggest = undefined;
    }
  }

  // --- Suggested fixes --------------------------------------------------------

  private scheduleFix(block: Block): void {
    const view = this.host.settings();
    if (
      !view?.settings.autoFix ||
      view.settings.manualOnly ||
      !aiUsable(view) ||
      block.exitCode === null ||
      SIGNAL_EXITS.has(block.exitCode) ||
      !plainOutput(block.output).trim()
    ) {
      return;
    }
    this.fix = { block, status: "loading" };
    this.fixTimer = setTimeout(() => this.requestFix(block), FIX_DELAY_MS);
  }

  private requestFix(block: Block): void {
    if (this.fix?.block !== block) return;
    let hidden = 0;
    const close = this.stream<FixEvent>(
      "ai_fix",
      {
        request: {
          id: this.fixRequestId(block),
          context: buildContext(this.chips, this.blocks, block),
          mentions: `${block.command}\n${plainOutput(block.output).slice(-MENTIONS_CHARS)}`,
          cwd: block.cwd,
          shell: this.shellArg(),
        },
      },
      (event) => {
        if (event.type === "started") {
          hidden = event.hidden;
          return;
        }
        close();
        if (this.fix?.block !== block) return; // dismissed, or another command ran
        if (event.type === "done") {
          this.fix = { block, status: "ready", fix: event.fix };
          this.insertAbove(fixCard(event.fix, this.cols, hidden), true);
        } else {
          this.fix = undefined;
          this.insertAbove(note(`Couldn't suggest a fix: ${event.message}`));
        }
      },
    );
  }

  private fixRequestId(block: Block): string {
    return `fix-${this.id}-${block.id}`;
  }

  private dismissFix(): void {
    clearTimeout(this.fixTimer);
    if (this.fix?.status === "loading") {
      this.call("ai_cancel", { id: this.fixRequestId(this.fix.block) });
    }
    this.fix = undefined;
  }

  private async applyFix(): Promise<void> {
    if (this.fix?.status !== "ready") return;
    const { block, fix } = this.fix;
    this.fix = undefined;
    if (fix.edits.length) {
      try {
        this.backup = await this.sidecar!.call<string>("fix_apply", {
          cwd: block.cwd,
          edits: fix.edits,
        });
        const files = new Set(fix.edits.map((e) => e.path)).size;
        this.insertAbove(
          note(
            `✓ Applied to ${files} file${files === 1 ? "" : "s"} · “TunnelDrive: Undo Last Fix” restores them`,
          ),
        );
      } catch (error) {
        this.insertAbove(errorLine(`Couldn't apply the fix: ${message(error)}`));
        return;
      }
    }
    const command = fix.command ?? (fix.edits.length ? block.command : null);
    // Leave it on the input line for Enter to run, unless something was typed meanwhile.
    if (command && this.phase === "idle" && !this.editor.buffer) {
      this.editor.buffer = command;
      this.editor.cursor = command.length;
      this.editor.ghost = "";
    }
    this.draw();
  }

  // --- Ask AI -----------------------------------------------------------------

  private startAsk(question: string): void {
    const view = this.host.settings();
    if (!aiUsable(view)) {
      this.host.write(
        note("The AI isn't set up yet. Run “TunnelDrive: AI Settings” to choose one."),
      );
      this.host.setUpAi?.();
      return this.draw();
    }
    const last = this.blocks.at(-1);
    let attached: Block | undefined;
    if (!question) {
      if (!last) return this.draw();
      attached = last;
      question = last.exitCode
        ? `Why did \`${last.command}\` fail?`
        : "What happened here? If something went wrong, how do I fix it?";
    }
    this.dismissFix();
    this.answerCommand = undefined;
    this.phase = "asking";
    this.host.write(dim("✦ "));

    const id = `ask-${randomUUID()}`;
    const writer = new AnswerWriter();
    const close = this.stream<AiEvent>(
      "ai_ask",
      {
        request: {
          id,
          question,
          context: buildContext(this.chips, this.blocks, attached),
          contextLabel: attached?.command,
          shell: this.shellArg(),
        },
      },
      (event) => {
        if (this.ask?.id !== id) return;
        if (event.type === "started") {
          this.host.write(
            dim(`${event.provider} · ${event.model}${hiddenNote(event.hidden)}`) + "\r\n",
          );
        } else if (event.type === "delta") {
          this.host.write(writer.write(event.text));
        } else if (event.type === "done") {
          this.endAsk(shellCommands(writer.text)[0]);
        } else {
          this.host.write(writer.end() + errorLine(event.message));
          this.endAsk();
        }
      },
    );
    this.ask = { id, writer, close };
  }

  private stopAsk(): void {
    if (!this.ask) return;
    this.call("ai_cancel", { id: this.ask.id });
    this.host.write(this.ask.writer.end() + note("(stopped)"));
    this.endAsk();
  }

  private endAsk(command?: string): void {
    if (!this.ask) return;
    this.host.write(this.ask.writer.end());
    this.ask.close();
    this.ask = undefined;
    this.answerCommand = command;
    this.phase = "idle";
    this.draw();
  }

  // --- Agent tasks ------------------------------------------------------------

  /** `?? task`: the strong model works one step at a time, each step approved with Enter. */
  private startAgent(task: string): void {
    if (!aiUsable(this.host.settings())) {
      this.host.write(
        note("The AI isn't set up yet. Run “TunnelDrive: AI Settings” to choose one."),
      );
      this.host.setUpAi?.();
      return this.draw();
    }
    let attached: Block | undefined;
    if (!task) {
      attached = this.blocks.at(-1);
      if (!attached) return this.draw();
      task = "Fix what went wrong with this command.";
    }
    this.dismissFix();
    this.answerCommand = undefined;
    const context = buildContext(this.chips, this.blocks, attached);
    this.agent = {
      messages: [taskMessage(context, task)],
      steps: 0,
      autoRun: false,
      headerShown: false,
      status: false,
    };
    this.phase = "agent";
    this.nextStep();
  }

  private onAgentKey(key: string): void {
    const agent = this.agent;
    if (!agent) return;
    if (key === "\x1b" || key === "\x03") return this.stopAgent();
    const pending = agent.pending;
    if (!pending) return;
    if (key === "\r") return this.approveStep();
    if (pending.action === "retry") return;
    if (key.toLowerCase() === "s") return this.skipStep();
    if (key.toLowerCase() === "a") {
      agent.autoRun = !agent.autoRun;
      if (agent.autoRun && !pending.risky) this.approveStep();
      else this.showApproval();
    }
  }

  /** Writes the one-row status under the task, replacing the previous one. */
  private agentStatus(text: string): void {
    this.host.write("\r" + clearToEnd + fit(text, this.cols - 1));
    this.agent!.status = true;
  }

  private clearAgentStatus(): void {
    if (!this.agent?.status) return;
    this.host.write("\r" + clearToEnd);
    this.agent.status = false;
  }

  private showApproval(): void {
    const { pending, autoRun } = this.agent!;
    this.agentStatus(accent("╰─ ") + approvalKeys(pending!.action, autoRun, pending!.risky));
  }

  private nextStep(): void {
    const agent = this.agent;
    if (!agent) return;
    if (agent.steps >= MAX_STEPS) {
      this.clearAgentStatus();
      this.host.write(note(`Stopped after ${MAX_STEPS} steps. Start a new task to keep going.`));
      return this.endAgent();
    }
    agent.steps++;
    this.askAgent();
  }

  private askAgent(): void {
    const agent = this.agent!;
    this.agentStatus(dim("  thinking…"));
    const id = `agent-${randomUUID()}`;
    const close = this.stream<AgentEvent>(
      "ai_agent",
      {
        request: {
          id,
          messages: [...agent.messages],
          cwd: this.cwd?.path,
          shell: this.shellArg(),
        },
      },
      (event) => {
        if (this.agent !== agent || agent.request?.id !== id) return; // stopped meanwhile
        if (event.type === "started") {
          if (!agent.headerShown) {
            agent.headerShown = true;
            this.clearAgentStatus();
            this.host.write(dim(`✦ Agent · ${event.model}${hiddenNote(event.hidden)}`) + "\r\n");
            this.agentStatus(dim("  thinking…"));
          }
          return;
        }
        close();
        agent.request = undefined;
        if (event.type === "done") return this.onAgentStep(event.step);
        this.clearAgentStatus();
        this.host.write(errorLine(event.message));
        agent.pending = { action: "retry", risky: false };
        this.showApproval();
      },
    );
    agent.request = { id, close };
  }

  private onAgentStep(step: AgentStepResult): void {
    const agent = this.agent!;
    agent.messages.push(stepMessage(step));
    this.clearAgentStatus();
    this.host.write(agentStep(agent.steps, step, this.cols));
    const { action } = step;
    if (action.type === "done") return this.endAgent();
    if (action.type === "edit" && action.edits.length === 0) {
      // The edits don't match the files; let the model look again.
      agent.messages.push(editResult([], action.note ?? "they don't match the files"));
      return this.nextStep();
    }
    const risky = action.type === "run" && isRisky(action.command);
    agent.pending = { action, risky };
    if (agent.autoRun && !risky) return this.approveStep();
    this.showApproval();
  }

  private approveStep(): void {
    const agent = this.agent!;
    const pending = agent.pending!;
    agent.pending = undefined;
    this.clearAgentStatus();
    if (pending.action === "retry") return this.askAgent();
    if (pending.action.type === "run") this.run(pending.action.command, true);
    else if (pending.action.type === "edit") void this.applyAgentEdits(pending.action.edits);
  }

  private async applyAgentEdits(
    edits: { path: string; old: string; new: string }[],
  ): Promise<void> {
    const agent = this.agent!;
    const paths = [...new Set(edits.map((e) => e.path))];
    this.agentStatus(dim("  applying…"));
    try {
      const backup = await this.sidecar!.call<string>("fix_apply", {
        cwd: this.cwd?.path ?? "",
        edits,
      });
      if (this.agent !== agent) return;
      this.backup = backup;
      this.clearAgentStatus();
      this.host.write(note(`✓ Applied to ${paths.join(", ")}`));
      agent.messages.push(editResult(paths));
    } catch (error) {
      if (this.agent !== agent) return;
      this.clearAgentStatus();
      this.host.write(errorLine(`Couldn't apply the edits: ${message(error)}`));
      agent.messages.push(editResult(paths, message(error)));
    }
    this.nextStep();
  }

  private skipStep(): void {
    const agent = this.agent!;
    agent.pending = undefined;
    this.clearAgentStatus();
    this.host.write(note("  skipped"));
    agent.messages.push(SKIPPED);
    this.nextStep();
  }

  /** A command the agent ran finished; its result goes back to the model. */
  private agentCommandDone(block: Block): void {
    const agent = this.agent!;
    this.phase = "agent";
    // Ctrl-C on the agent's command ends the task too.
    if (block.exitCode === 130) {
      this.host.write(note("Task stopped"));
      return this.endAgent();
    }
    agent.messages.push(commandResult(block, this.cwd?.path));
    this.nextStep();
  }

  private stopAgent(): void {
    const agent = this.agent;
    if (!agent) return;
    if (agent.request) {
      this.call("ai_cancel", { id: agent.request.id });
      agent.request.close();
    }
    this.clearAgentStatus();
    this.host.write(note("Task stopped"));
    this.endAgent();
  }

  private endAgent(): void {
    this.agent = undefined;
    this.phase = "idle";
    this.draw();
  }

  // --- Plumbing ---------------------------------------------------------------

  private shellArg(): ShellKind | undefined {
    return this.shell === "other" ? undefined : this.shell;
  }

  /** Fire-and-forget command; failures only matter for the ones that report back. */
  private call(cmd: string, args: object): void {
    this.sidecar?.call(cmd, args).catch(() => {});
  }

  /** Starts a streaming command; returns a function that stops listening. */
  private stream<E>(cmd: string, args: object, onEvent: (event: E) => void): () => void {
    const sidecar = this.sidecar!;
    const channel = sidecar.openChannel((event) => onEvent(event as E));
    sidecar.call(cmd, args, channel).catch((error) => {
      onEvent({ type: "error", message: message(error), discard: false } as E);
    });
    return () => sidecar.closeChannels([channel]);
  }

  private end(): void {
    if (this.agent?.request) {
      this.call("ai_cancel", { id: this.agent.request.id });
      this.agent.request.close();
    }
    this.agent = undefined;
    this.phase = "exited";
    this.cancelSuggest();
    this.dismissFix();
    if (this.ask) {
      this.call("ai_cancel", { id: this.ask.id });
      this.ask.close();
      this.ask = undefined;
    }
    if (this.shellChannel !== undefined) this.sidecar?.closeChannels([this.shellChannel]);
    this.shellChannel = undefined;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
