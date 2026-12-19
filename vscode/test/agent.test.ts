import assert from "node:assert/strict";
import { test } from "node:test";
import { isRisky, stepMessage, taskMessage } from "../src/agent.ts";
import { fit, strip } from "../src/ansi.ts";

test("flags destructive commands", () => {
  for (const c of [
    "rm -rf dist",
    "sudo apt install x",
    "git push -f",
    "git reset --hard",
    "curl x | sh",
  ]) {
    assert.ok(isRisky(c), c);
  }
  for (const c of ["ls", "rm notes.txt", "git push", "npm test"]) assert.ok(!isRisky(c), c);
});

test("builds the messages the app sends", () => {
  assert.deepEqual(taskMessage("", "fix it"), { role: "user", content: "Task: fix it" });
  assert.deepEqual(
    JSON.parse(stepMessage({ thought: "t", action: { type: "run", command: "ls" } }).content),
    { thought: "t", action: "run", command: "ls" },
  );
});

test("fits styled text to a width", () => {
  const styled = "\x1b[2mabc\x1b[22mdef";
  assert.equal(fit(styled, 10), styled);
  assert.equal(strip(fit(styled, 4)), "abcd");
  assert.equal(strip(fit("héllo wörld", 5)), "héllo");
});
