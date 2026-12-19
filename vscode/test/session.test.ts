import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { strip } from "../src/ansi.ts";
import type { PtyEvent, SettingsView } from "../src/protocol.ts";
import { TerminalSession, type SidecarLike } from "../src/session.ts";
import { Sidecar } from "../src/sidecar.ts";

type Call = { cmd: string; args: Record<string, unknown>; channel?: number };

/** Answers commands from `replies` and lets the test send channel events. */
class FakeSidecar implements SidecarLike {
  calls: Call[] = [];
  replies: Record<string, unknown> = { history_load: ["git status"], pty_spawn: "zsh" };
  private listeners = new Map<number, (event: unknown) => void>();
  private next = 1;

  openChannel(onEvent: (event: unknown) => void): number {
    this.listeners.set(this.next, onEvent);
    return this.next++;
  }

  closeChannels(channels: number[]): void {
    channels.forEach((c) => this.listeners.delete(c));
  }

  call<T>(cmd: string, args: object = {}, channel?: number): Promise<T> {
    this.calls.push({ cmd, args: args as Record<string, unknown>, channel });
    return Promise.resolve((this.replies[cmd] ?? null) as T);
  }

  /** Sends an event on the channel of the latest `cmd` call. */
  emit(cmd: string, event: unknown): void {
    const call = [...this.calls].reverse().find((c) => c.cmd === cmd);
    this.listeners.get(call!.channel!)?.(event);
  }

  shell(...events: PtyEvent[]): void {
    this.emit("pty_spawn", events);
  }

  sent(cmd: string): Call[] {
    return this.calls.filter((c) => c.cmd === cmd);
  }
}

const SETTINGS: SettingsView = {
  settings: {
    provider: "claude",
    claude: { baseUrl: "", fastModel: "fast", strongModel: "strong" },
    openai: { baseUrl: "", fastModel: "", strongModel: "" },
    ollama: { baseUrl: "", fastModel: "", strongModel: "" },
    autoFix: true,
    autosuggest: false,
    manualOnly: false,
  },
  keys: { claude: "keychain" },
};

const cwd = { path: "/home/me/app", display: "~/app" };

async function start(t: TestContext, settings: SettingsView | undefined = SETTINGS) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sidecar = new FakeSidecar();
  let screen = "";
  let closed = false;
  const session = new TerminalSession({
    sidecar: async () => sidecar,
    settings: () => settings,
    write: (data) => (screen += data),
    close: () => (closed = true),
  });
  await session.open(80, 24);
  sidecar.shell({ type: "prompt", cwd });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return {
    sidecar,
    session,
    /** What was written since the last read, without escapes. */
    screen: () => {
      const text = strip(screen);
      screen = "";
      return text;
    },
    /** The same, with escapes. */
    raw: () => {
      const text = screen;
      screen = "";
      return text;
    },
    closed: () => closed,
    flush,
  };
}

test("starts the shell and draws the prompt", async (t) => {
  const { sidecar, screen } = await start(t);
  const spawn = sidecar.sent("pty_spawn")[0];
  assert.deepEqual(spawn.args, { sessionId: spawn.args.sessionId, cols: 80, rows: 24, cwd: null });
  assert.ok(screen().endsWith("~/app ❯ \r"));
});

test("runs a typed command and shows its output", async (t) => {
  const { sidecar, session, screen } = await start(t);
  screen();
  session.handleInput("ls -la\r");
  assert.equal(sidecar.sent("pty_write")[0].args.data, "\x1b[200~ls -la\x1b[201~\r");
  assert.deepEqual(sidecar.sent("history_add")[0].args, { command: "ls -la" });
  // The line as run (the cursor moves to its end), then a new line for the output.
  assert.match(screen(), /~\/app ❯ ls -la\r\r\n$/);

  sidecar.shell(
    { type: "commandStart", command: "ls -la", cwd },
    { type: "output", data: "a.txt\r\nb.txt" },
    { type: "commandEnd", exitCode: 0 },
    { type: "prompt", cwd },
  );
  // Output, then a newline because it didn't end with one, then the next prompt.
  assert.match(screen(), /^a\.txt\r\nb\.txt\r\n\r~\/app ❯ \r$/);
});

test("keys go straight to the shell while a command runs", async (t) => {
  const { sidecar, session } = await start(t);
  session.handleInput("cat\r");
  sidecar.shell({ type: "commandStart", command: "cat", cwd });
  session.handleInput("hi\x03");
  assert.equal(sidecar.sent("pty_write")[1].args.data, "hi\x03");
});

test("ghost text from history; Tab takes it", async (t) => {
  const { sidecar, session, screen } = await start(t);
  screen();
  session.handleInput("git s");
  assert.ok(screen().endsWith("~/app ❯ git status\r"));
  session.handleInput("\t\r");
  assert.equal(sidecar.sent("pty_write")[0].args.data, "\x1b[200~git status\x1b[201~\r");
});

test("suggests a fix after a failure, and Tab applies it and reruns", async (t) => {
  const { sidecar, session, screen, flush } = await start(t);
  session.handleInput("npm run build\r");
  sidecar.shell(
    { type: "commandStart", command: "npm run build", cwd },
    { type: "output", data: "src/a.ts:1 error: foo is not defined\r\n" },
    { type: "commandEnd", exitCode: 2 },
    { type: "prompt", cwd },
  );
  const afterFailure = screen();
  assert.match(afterFailure, /✗ exit 2 · \d+ms\r\n/);
  assert.ok(afterFailure.endsWith("~/app ❯ ✦ looking for a fix…\r"));

  t.mock.timers.tick(600);
  const request = sidecar.sent("ai_fix")[0].args.request as Record<string, string>;
  assert.equal(request.cwd, "/home/me/app");
  assert.match(request.mentions, /^npm run build\nsrc\/a\.ts:1 error/);
  assert.match(
    request.context,
    /The question is about this command:\n\n\$ npm run build\n\(exit code 2/,
  );

  sidecar.replies.fix_apply = "backup-1";
  sidecar.emit("ai_fix", {
    type: "done",
    fix: {
      explanation: "foo isn't imported.",
      edits: [{ path: "src/a.ts", old: "foo()", new: "import foo;\nfoo()" }],
      command: null,
      note: null,
    },
  });
  const card = screen();
  assert.match(card, /╭─ ✦ Suggested fix\r\n│ foo isn't imported\./);
  assert.ok(card.endsWith("~/app ❯ ⇥ apply fix and rerun\r"), JSON.stringify(card));

  session.handleInput("\t");
  await flush();
  assert.deepEqual(sidecar.sent("fix_apply")[0].args, {
    cwd: "/home/me/app",
    edits: [{ path: "src/a.ts", old: "foo()", new: "import foo;\nfoo()" }],
  });
  // No command in the fix, so the failed one reruns.
  assert.equal(sidecar.sent("pty_write").at(-1)!.args.data, "\x1b[200~npm run build\x1b[201~\r");
  assert.match(screen(), /✓ Applied to 1 file/);

  assert.equal(await session.undoFix(), "Fix undone.");
  assert.deepEqual(sidecar.sent("fix_undo")[0].args, { backup: "backup-1" });
});

async function adviceOnly(t: TestContext) {
  const s = await start(t);
  s.session.handleInput("asdfasd\r");
  s.sidecar.shell(
    { type: "commandStart", command: "asdfasd", cwd },
    { type: "output", data: "zsh: command not found: asdfasd\r\n" },
    { type: "commandEnd", exitCode: 127 },
    { type: "prompt", cwd },
  );
  t.mock.timers.tick(600);
  // Nothing to apply or run: just advice.
  const fix = { explanation: "No program named asdfasd.", edits: [], command: null, note: null };
  s.sidecar.emit("ai_fix", { type: "done", fix });
  s.raw();
  return s;
}

test("Esc erases a fix card that's still above the prompt", async (t) => {
  const { session, raw } = await adviceOnly(t);
  session.handleInput("\x1b");
  // Header, explanation and keys: from the input line, three rows up, clear,
  // then the prompt again.
  assert.match(raw(), /\r\x1b\[J\x1b\[3A\r\x1b\[J\r\x1b\[J.*~\/app[^\n]*$/);
});

test("Esc leaves the card once the terminal was resized", async (t) => {
  const { session, raw } = await adviceOnly(t);
  session.setDimensions(60, 24);
  raw();
  session.handleInput("\x1b");
  assert.doesNotMatch(raw(), /\x1b\[\d+A/);
});

test("no fix for Ctrl-C, silent failures or without a key", async (t) => {
  const run = async (exitCode: number, output: string, settings?: SettingsView) => {
    const { sidecar, session } = await start(t, settings);
    session.handleInput("x\r");
    sidecar.shell(
      { type: "commandStart", command: "x", cwd },
      { type: "output", data: output },
      { type: "commandEnd", exitCode },
      { type: "prompt", cwd },
    );
    t.mock.timers.tick(600);
    t.mock.timers.reset();
    return sidecar.sent("ai_fix").length;
  };
  assert.equal(await run(130, "^C"), 0);
  assert.equal(await run(1, ""), 0);
  assert.equal(await run(1, "boom", { ...SETTINGS, keys: {} }), 0);
  assert.equal(await run(1, "boom"), 1);
});

test("? asks the AI; Tab inserts the command from the answer", async (t) => {
  const { sidecar, session, screen } = await start(t);
  screen();
  session.handleInput("? undo my last commit\r");
  const request = sidecar.sent("ai_ask")[0].args.request as Record<string, string>;
  assert.equal(request.question, "undo my last commit");
  assert.equal(request.shell, "zsh");

  sidecar.emit("ai_ask", { type: "started", provider: "Claude", model: "strong" });
  sidecar.emit("ai_ask", { type: "delta", text: "Run:\n```sh\ngit reset --soft HEAD~1\n```" });
  sidecar.emit("ai_ask", { type: "done" });
  const answer = screen();
  assert.match(answer, /✦ Claude · strong\r\nRun:\r\n```sh\r\ngit reset --soft HEAD~1\r\n```\r\n/);
  assert.ok(answer.endsWith("~/app ❯ ⇥ git reset --soft HEAD~1\r"));

  session.handleInput("\t");
  assert.ok(screen().endsWith("~/app ❯ git reset --soft HEAD~1\r"));
});

test("Esc stops an answer", async (t) => {
  const { sidecar, session, screen } = await start(t);
  session.handleInput("? explain\r");
  const id = (sidecar.sent("ai_ask")[0].args.request as Record<string, string>).id;
  sidecar.emit("ai_ask", { type: "delta", text: "Well" });
  screen();
  session.handleInput("\x1b");
  assert.deepEqual(sidecar.sent("ai_cancel").at(-1)!.args, { id });
  assert.match(screen(), /^\r\n\(stopped\)\r\n\r~\/app ❯ \r$/);
  // Late events from the cancelled request are ignored.
  sidecar.emit("ai_ask", { type: "delta", text: "late" });
  assert.equal(screen(), "");
});

test("? with nothing else asks about the last command", async (t) => {
  const { sidecar, session } = await start(t);
  session.handleInput("make\r");
  sidecar.shell(
    { type: "commandStart", command: "make", cwd },
    { type: "commandEnd", exitCode: 2 },
    { type: "prompt", cwd },
  );
  session.handleInput("?\r");
  const request = sidecar.sent("ai_ask")[0].args.request as Record<string, string>;
  assert.equal(request.question, "Why did `make` fail?");
  assert.equal(request.contextLabel, "make");
});

test("asks for a key instead of calling the AI without one", async (t) => {
  const { sidecar, session, screen } = await start(t, { ...SETTINGS, keys: {} });
  session.handleInput("? hi\r");
  assert.equal(sidecar.sent("ai_ask").length, 0);
  assert.match(screen(), /No API key yet\. Run “TunnelDrive: AI Settings”/);
});

test("closes when the shell exits", async (t) => {
  const { sidecar, closed } = await start(t);
  sidecar.shell({ type: "exit", code: 0 });
  assert.equal(closed(), true);
});

const real = join(import.meta.dirname, "../../src-tauri/target/debug/tunneldrive-sidecar");

test(
  "runs a command in a real shell",
  { skip: !existsSync(real) && "no debug build" },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "tunneldrive-session-"));
    const sidecar = new Sidecar({
      command: real,
      args: ["--data-dir", join(dir, "data"), "--cache-dir", join(dir, "cache")],
      log: () => {},
    });
    try {
      let screen = "";
      const session = new TerminalSession({
        sidecar: async () => sidecar,
        settings: () => undefined,
        write: (data) => (screen += data),
        close: () => {},
        cwd: dir,
      });
      await session.open(80, 24);
      const until = async (pattern: RegExp) => {
        for (let i = 0; i < 100 && !pattern.test(strip(screen)); i++) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.match(strip(screen), pattern);
      };
      await until(/❯ /);
      session.handleInput("echo tunnel-$((40 + 2)); false\r");
      await until(/tunnel-42\r\n✗ exit 1/);
      session.dispose();
    } finally {
      sidecar.dispose();
      await sidecar.exited;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
