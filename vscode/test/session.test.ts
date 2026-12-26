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
    maskSecrets: true,
    hidePatterns: [],
    hideCommands: [],
  },
  keys: { claude: "keychain" },
  hiddenValues: 0,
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

test("Tab completes a path, then lists the matches", async (t) => {
  const { sidecar, session, screen, flush } = await start(t);
  sidecar.replies.path_complete = { input: "go run internal/", matches: ["internal/"] };
  session.handleInput("go run int\t");
  await flush();
  assert.deepEqual(sidecar.sent("path_complete")[0].args, { input: "go run int", cwd: cwd.path });
  assert.match(screen(), /go run internal\/\r$/);

  sidecar.replies.path_complete = { input: "go run internal/", matches: ["a.go", "b.go"] };
  session.handleInput("\t");
  await flush();
  assert.match(screen(), /a\.go {2}b\.go\r\n\r~\/app ❯ go run internal\/\r$/);

  // An answer for a line that has changed since is dropped.
  sidecar.replies.path_complete = { input: "go run internal/x", matches: ["x"] };
  session.handleInput("\t");
  session.handleInput("y\r");
  await flush();
  assert.equal(sidecar.sent("pty_write")[0].args.data, "\x1b[200~go run internal/y\x1b[201~\r");
});

test("suggests a fix after a failure, and Tab applies it without running anything", async (t) => {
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
  assert.ok(card.endsWith("~/app ❯ ⇥ apply fix\r"), JSON.stringify(card));

  session.handleInput("\t");
  await flush();
  assert.deepEqual(sidecar.sent("fix_apply")[0].args, {
    cwd: "/home/me/app",
    edits: [{ path: "src/a.ts", old: "foo()", new: "import foo;\nfoo()" }],
  });
  // No command in the fix, so the failed one is ready to rerun, but only Enter runs it.
  assert.equal(sidecar.sent("pty_write").length, 1);
  const applied = screen();
  assert.match(applied, /✓ Applied to 1 file/);
  assert.ok(applied.endsWith("~/app ❯ npm run build\r"), JSON.stringify(applied));

  assert.equal(await session.undoFix(), "Fix undone.");
  assert.deepEqual(sidecar.sent("fix_undo")[0].args, { backup: "backup-1" });

  session.handleInput("\r");
  assert.equal(sidecar.sent("pty_write").length, 2);
  assert.equal(sidecar.sent("pty_write")[1].args.data, "\x1b[200~npm run build\x1b[201~\r");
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

  sidecar.emit("ai_ask", { type: "started", provider: "Claude", model: "strong", hidden: 0 });
  sidecar.emit("ai_ask", { type: "delta", text: "Run:\n```sh\ngit reset --soft HEAD~1\n```" });
  sidecar.emit("ai_ask", { type: "done" });
  const answer = screen();
  assert.match(answer, /✦ Claude · strong\r\nRun:\r\n```sh\r\ngit reset --soft HEAD~1\r\n```\r\n/);
  assert.ok(answer.endsWith("~/app ❯ ⇥ git reset --soft HEAD~1\r"));

  session.handleInput("\t");
  assert.ok(screen().endsWith("~/app ❯ git reset --soft HEAD~1\r"));
});

test("says how many secrets were hidden from the AI", async (t) => {
  const { sidecar, session, screen } = await start(t);
  session.handleInput("? why does login fail\r");
  sidecar.emit("ai_ask", { type: "started", provider: "Claude", model: "strong", hidden: 2 });
  assert.match(screen(), /Claude · strong · 2 secrets hidden\r\n$/);
  sidecar.emit("ai_ask", { type: "done" });

  session.handleInput("?? log in\r");
  sidecar.emit("ai_agent", { type: "started", provider: "Claude", model: "strong", hidden: 1 });
  assert.match(screen(), /✦ Agent · strong · 1 secret hidden\r\n/);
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

test("asks for set-up instead of calling the AI without a key", async (t) => {
  const { sidecar, session, screen } = await start(t, { ...SETTINGS, keys: {} });
  session.handleInput("? hi\r");
  assert.equal(sidecar.sent("ai_ask").length, 0);
  assert.match(screen(), /The AI isn't set up yet\. Run “TunnelDrive: AI Settings”/);
});

test("calls an OpenAI-compatible server that needs no key", async (t) => {
  const settings = {
    ...SETTINGS.settings,
    provider: "openai" as const,
    openai: { baseUrl: "http://localhost:1234/v1", fastModel: "m", strongModel: "m" },
  };
  const { sidecar, session } = await start(t, { ...SETTINGS, settings, keys: {} });
  session.handleInput("? hi\r");
  assert.equal(sidecar.sent("ai_ask").length, 1);
});

test("closes when the shell exits", async (t) => {
  const { sidecar, closed } = await start(t);
  sidecar.shell({ type: "exit", code: 0 });
  assert.equal(closed(), true);
});

type AgentRequest = { id: string; messages: { role: string; content: string }[]; cwd: string };
const agentRequest = (sidecar: FakeSidecar, n = -1) =>
  sidecar.sent("ai_agent").at(n)!.args.request as AgentRequest;
const step = (thought: string, action: Record<string, unknown>) => ({
  type: "done",
  step: { thought, action },
});

test("?? runs an agent task step by step", async (t) => {
  const { sidecar, session, screen } = await start(t);
  screen();
  session.handleInput("?? make the test pass\r");
  const first = agentRequest(sidecar);
  assert.equal(first.cwd, "/home/me/app");
  // Nothing ran yet and the fake reports no git details, so there's no context to send.
  assert.equal(first.messages[0].content, "Task: make the test pass");

  sidecar.emit("ai_agent", { type: "started", provider: "Claude", model: "strong", hidden: 0 });
  sidecar.emit(
    "ai_agent",
    step("Run the tests to see what fails.", { type: "run", command: "npm test" }),
  );
  const shown = screen();
  assert.match(shown, /✦ Agent · strong\r\n/);
  assert.match(shown, /✦ 1 {2}Run the tests to see what fails\.\r\n│ {4}\$ npm test\r\n/);
  assert.ok(shown.endsWith("╰─ ⏎ run · s skip · a auto-run safe steps: off · esc stop"), shown);

  session.handleInput("\r");
  assert.equal(sidecar.sent("pty_write").at(-1)!.args.data, "\x1b[200~npm test\x1b[201~\r");
  sidecar.shell(
    { type: "commandStart", command: "npm test", cwd },
    { type: "output", data: "1 failing\r\n" },
    { type: "commandEnd", exitCode: 1 },
    { type: "prompt", cwd },
  );
  // The agent handles its own failures: no fix card, the result goes back instead.
  t.mock.timers.tick(600);
  assert.equal(sidecar.sent("ai_fix").length, 0);
  const second = agentRequest(sidecar);
  assert.equal(second.messages.length, 3);
  assert.deepEqual(JSON.parse(second.messages[1].content), {
    thought: "Run the tests to see what fails.",
    action: "run",
    command: "npm test",
  });
  assert.match(
    second.messages[2].content,
    /^Ran: npm test\nExit code: 1\nCurrent directory: \/home\/me\/app\n<output>\n1 failing\n<\/output>$/,
  );

  screen();
  sidecar.emit("ai_agent", step("", { type: "done", summary: "Fixed the import." }));
  assert.match(screen(), /✓ Done: Fixed the import\.\r\n\r.*~\/app ❯ \r$/);
});

test("agent edits are applied with a backup", async (t) => {
  const { sidecar, session, screen, flush } = await start(t);
  sidecar.replies.fix_apply = "backup-7";
  session.handleInput("?? rename it\r");
  const edits = [{ path: "a.ts", old: "foo", new: "bar" }];
  sidecar.emit("ai_agent", step("Rename foo.", { type: "edit", edits, note: null }));
  assert.match(screen(), /│ {4}a\.ts\r\n│ {4}- foo\r\n│ {4}\+ bar\r\n\r╰─ ⏎ apply/);
  session.handleInput("\r");
  await flush();
  assert.deepEqual(sidecar.sent("fix_apply")[0].args, { cwd: "/home/me/app", edits });
  assert.equal(agentRequest(sidecar).messages.at(-1)!.content, "Applied the edits to a.ts.");
  assert.match(screen(), /✓ Applied to a\.ts/);
  assert.equal(await session.undoFix(), "Fix undone.");
});

test("risky commands wait even with auto-run on; safe ones don't", async (t) => {
  const { sidecar, session, screen } = await start(t);
  session.handleInput("?? clean up\r");
  sidecar.emit("ai_agent", step("Delete the build.", { type: "run", command: "rm -rf dist" }));
  assert.match(screen(), /risky · ⏎ run/);
  session.handleInput("a");
  assert.equal(sidecar.sent("pty_write").length, 0);
  assert.match(screen(), /auto-run safe steps: on/);

  session.handleInput("s");
  assert.equal(agentRequest(sidecar).messages.at(-1)!.content, SKIPPED_TEXT);
  sidecar.emit("ai_agent", step("List what's left.", { type: "run", command: "ls" }));
  assert.equal(sidecar.sent("pty_write").at(-1)!.args.data, "\x1b[200~ls\x1b[201~\r");
});

const SKIPPED_TEXT = "The user skipped this step. Choose another way, or finish if there is none.";

test("Esc stops a task while the model thinks", async (t) => {
  const { sidecar, session, screen } = await start(t);
  session.handleInput("?? do it\r");
  const { id } = agentRequest(sidecar);
  screen();
  session.handleInput("\x1b");
  assert.deepEqual(sidecar.sent("ai_cancel").at(-1)!.args, { id });
  assert.match(screen(), /Task stopped\r\n\r.*~\/app ❯ \r$/);
  sidecar.emit("ai_agent", step("late", { type: "run", command: "ls" }));
  assert.equal(screen(), "");
});

test("Ctrl-C on the agent's command ends the task", async (t) => {
  const { sidecar, session, screen } = await start(t);
  session.handleInput("?? serve it\r");
  sidecar.emit("ai_agent", step("Start the server.", { type: "run", command: "npm start" }));
  session.handleInput("\r");
  sidecar.shell(
    { type: "commandStart", command: "npm start", cwd },
    { type: "commandEnd", exitCode: 130 },
    { type: "prompt", cwd },
  );
  assert.equal(sidecar.sent("ai_agent").length, 1);
  assert.match(screen(), /Task stopped\r\n\r.*~\/app ❯ \r$/);
});

test("a failed model request can be retried", async (t) => {
  const { sidecar, session, screen } = await start(t);
  session.handleInput("?? go\r");
  sidecar.emit("ai_agent", { type: "error", message: "overloaded" });
  assert.match(screen(), /overloaded\r\n\r╰─ ⏎ retry · esc stop$/);
  session.handleInput("\r");
  assert.equal(sidecar.sent("ai_agent").length, 2);
});

test("a bare ?? fixes the last command", async (t) => {
  const { sidecar, session } = await start(t);
  session.handleInput("make\r");
  sidecar.shell(
    { type: "commandStart", command: "make", cwd },
    { type: "commandEnd", exitCode: 2 },
    { type: "prompt", cwd },
  );
  session.handleInput("??\r");
  const content = agentRequest(sidecar).messages[0].content;
  assert.match(content, /The question is about this command:\n\n\$ make/);
  assert.match(content, /Task: Fix what went wrong with this command\.$/);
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
