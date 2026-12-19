import assert from "node:assert/strict";
import { test } from "node:test";
import { strip } from "../src/ansi.ts";
import { LineEditor, tokenize } from "../src/editor.ts";

function type(editor: LineEditor, data: string) {
  return tokenize(data).map((key) => editor.handle(key));
}

test("splits input into keys, escape sequences and pastes", () => {
  assert.deepEqual(tokenize("ab\x1b[D\x1b[1;5C\x1bb\x1bOH\x1b"), [
    "a",
    "b",
    "\x1b[D",
    "\x1b[1;5C",
    "\x1bb",
    "\x1bOH",
    "\x1b",
  ]);
  assert.deepEqual(tokenize("x\x1b[200~a\nb\x1b[201~y"), ["x", "\x1b[200~a\nb\x1b[201~", "y"]);
  assert.deepEqual(tokenize("é😀"), ["é", "😀"]);
});

test("edits the line", () => {
  const editor = new LineEditor();
  type(editor, "git stauts");
  type(editor, "\x7f\x7f\x7ftus");
  assert.equal(editor.buffer, "git status");
  type(editor, "\x01\x1b[1;5C\x1b[C");
  assert.equal(editor.cursor, 4);
  type(editor, "-C x ");
  assert.equal(editor.buffer, "git -C x status");
  type(editor, "\x05\x17");
  assert.equal(editor.buffer, "git -C x ");
  type(editor, "\x15");
  assert.equal(editor.buffer, "");
  assert.deepEqual(type(editor, "\x04"), ["eof"]);
});

test("Tab and → at the end take the ghost text", () => {
  const editor = new LineEditor();
  type(editor, "git c");
  editor.ghost = "ommit";
  assert.deepEqual(type(editor, "\t"), ["edit"]);
  assert.equal(editor.buffer, "git commit");
  assert.deepEqual(type(editor, "\t"), ["tab"]);
  editor.ghost = " -m";
  type(editor, "\x1b[C");
  assert.equal(editor.buffer, "git commit -m");
});

test("↑ and ↓ walk history and come back to the draft", () => {
  const editor = new LineEditor();
  editor.history = ["ls", "git status"];
  type(editor, "np");
  type(editor, "\x1b[A");
  assert.equal(editor.buffer, "git status");
  type(editor, "\x1b[A\x1b[A");
  assert.equal(editor.buffer, "ls");
  type(editor, "\x1b[B\x1b[B");
  assert.equal(editor.buffer, "np");
});

test("a pasted line with a newline runs", () => {
  const editor = new LineEditor();
  assert.deepEqual(type(editor, "\x1b[200~echo a\r\necho b\x1b[201~"), ["submit"]);
  assert.equal(editor.buffer, "echo a\necho b");
});

test("renders the prompt, line and ghost, with the cursor in place", () => {
  const editor = new LineEditor();
  type(editor, "git c");
  editor.ghost = "ommit";
  const out = editor.render("$ ", 80);
  assert.equal(strip(out), "\r$ git commit\r");
  // Cursor after "git c": column 7.
  assert.ok(out.endsWith("\r\x1b[7C"), JSON.stringify(out));
});

test("tracks wrapped lines so the next render starts at the top", () => {
  const editor = new LineEditor();
  type(editor, "x".repeat(25));
  // 2 + 25 = 27 characters on 10 columns: rows 0–2, cursor on row 2.
  editor.render("$ ", 10);
  const again = editor.render("$ ", 10);
  assert.ok(again.startsWith("\x1b[2A\r"), JSON.stringify(again));
  // A line that exactly fills the row gets an explicit wrap.
  const full = new LineEditor();
  type(full, "x".repeat(8));
  assert.ok(full.render("$ ", 10).includes("\r\n"));
});

test("shows the hint only on an empty line", () => {
  const editor = new LineEditor();
  assert.equal(strip(editor.render("$ ", 80, "⇥ apply fix")), "\r$ ⇥ apply fix\r");
  type(editor, "l");
  assert.equal(strip(editor.render("$ ", 80, "⇥ apply fix")), "\r$ l\r");
});
