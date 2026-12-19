import assert from "node:assert/strict";
import { test } from "node:test";
import { plainOutput, strip } from "../src/ansi.ts";
import {
  AnswerWriter,
  fixAction,
  fixCard,
  formatDuration,
  prompt,
  rowsOf,
  shellCommands,
  statusLine,
  wrap,
} from "../src/render.ts";

test("prompt shows the folder and git branch", () => {
  assert.equal(
    strip(prompt("~/app", { cwd: "~/app", git: { branch: "main", dirty: 2 } }, false)),
    "~/app git:(main*) ❯ ",
  );
  assert.equal(strip(prompt("~", undefined, true)), "~ ❯ ");
});

test("status line only for failures and slow commands", () => {
  assert.equal(strip(statusLine(1, 1234)), "✗ exit 1 · 1.2s\r\n");
  assert.equal(strip(statusLine(0, 3400)), "✓ 3.4s\r\n");
  assert.equal(statusLine(0, 200), "");
  assert.equal(formatDuration(125_000), "2m 5s");
});

test("wraps at spaces and splits long words", () => {
  assert.deepEqual(wrap("one two three", 7), ["one two", "three"]);
  assert.deepEqual(wrap("abcdefghij", 4), ["abcd", "efgh", "ij"]);
  assert.deepEqual(wrap("a\nb", 10), ["a", "b"]);
});

test("fix card shows the explanation, the diff and the keys", () => {
  const fix = {
    explanation: "foo isn't imported.",
    edits: [{ path: "src/a.ts", old: "bar()", new: 'import { foo } from "./foo";\nbar()' }],
    command: "npm run build",
    note: null,
  };
  const card = strip(fixCard(fix, 80)).split("\r\n");
  assert.deepEqual(card, [
    "╭─ ✦ Suggested fix",
    "│ foo isn't imported.",
    "│ src/a.ts",
    "│ - bar()",
    '│ + import { foo } from "./foo";',
    "│ + bar()",
    "│ $ npm run build",
    "╰─ ⇥ apply fix and rerun · ? explain · esc dismiss",
    "",
  ]);
  assert.equal(fixAction({ ...fix, edits: [] }), "run it");
  assert.equal(fixAction({ ...fix, edits: [], command: null }), null);
});

test("finds shell commands in fenced blocks", () => {
  const answer = "Try:\n```bash\n$ git reset --soft HEAD~1\n```\nor\n```js\nx()\n```\n```\nls\n```";
  assert.deepEqual(shellCommands(answer), ["git reset --soft HEAD~1", "ls"]);
});

test("styles code in answers as it streams", () => {
  const writer = new AnswerWriter();
  const out = writer.write("Run\n``") + writer.write("`sh\nls -la\n```\ndone") + writer.end();
  assert.equal(strip(out), "Run\r\n```sh\r\nls -la\r\n```\r\ndone\r\n");
  assert.ok(out.includes("\x1b[38;2;242;163;58mls -la"), JSON.stringify(out));
  assert.equal(writer.text, "Run\n```sh\nls -la\n```\ndone");
});

test("plain output collapses redraws and drops escapes", () => {
  assert.equal(
    plainOutput("\x1b[32mok\x1b[0m\r\n10%\r50%\r100%\r\n\x1b]0;title\x07end"),
    "ok\n100%\nend",
  );
});

test("counts the rows text takes, with wrapping", () => {
  assert.equal(rowsOf("one\r\ntwo\r\n", 80), 2);
  assert.equal(
    rowsOf("x".repeat(80) + "\r\n" + "\x1b[2m" + "y".repeat(81) + "\x1b[22m\r\n", 80),
    3,
  );
  assert.equal(rowsOf("\r\n", 80), 1);
});

test("fix card says when secrets were hidden", () => {
  const fix = { explanation: "x", edits: [], command: null, note: null };
  assert.equal(
    strip(fixCard(fix, 80, 3)).split("\r\n")[0],
    "╭─ ✦ Suggested fix · 3 secrets hidden",
  );
  assert.equal(strip(fixCard(fix, 80)).split("\r\n")[0], "╭─ ✦ Suggested fix");
});
