import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Sidecar } from "../src/sidecar.ts";

const fake = join(import.meta.dirname, "fake-sidecar.ts");

function startFake(protocol = 1) {
  const logs: string[] = [];
  process.env.FAKE_PROTOCOL = String(protocol);
  const sidecar = new Sidecar({
    command: process.execPath,
    args: [fake],
    log: (line) => logs.push(line),
  });
  return { sidecar, logs };
}

test("replies to commands in order", async () => {
  const { sidecar } = startFake();
  assert.equal((await sidecar.ready).version, "0.0.0-fake");
  const replies = await Promise.all([
    sidecar.call("echo", { n: 1 }),
    sidecar.call("echo", { n: 2 }),
  ]);
  assert.deepEqual(replies, [{ n: 1 }, { n: 2 }]);
  await assert.rejects(sidecar.call("fail"), { message: "it failed" });
  sidecar.dispose();
  assert.equal(await sidecar.exited, 0);
});

test("routes events to their channel", async () => {
  const { sidecar } = startFake();
  const events: unknown[] = [];
  const channel = sidecar.openChannel((event) => events.push(event));
  await sidecar.call("stream", {}, channel);
  assert.deepEqual(events, [{ n: 1 }, { n: 2 }]);

  sidecar.closeChannels([channel]);
  await sidecar.call("stream", {}, channel);
  assert.equal(events.length, 2);
  sidecar.dispose();
});

test("refuses a backend speaking another protocol", async () => {
  const { sidecar } = startFake(2);
  await assert.rejects(sidecar.ready, /speaks protocol 2, but this extension needs 1/);
  await sidecar.exited;
  assert.equal(sidecar.running, false);
});

test("fails pending calls when the backend dies", async () => {
  const { sidecar, logs } = startFake();
  await sidecar.ready;
  await assert.rejects(sidecar.call("crash"), { message: "TunnelDrive backend stopped" });
  assert.equal(await sidecar.exited, 3);
  assert.ok(logs.includes("crashing"), logs.join("\n"));
  await assert.rejects(sidecar.call("echo"), { message: "TunnelDrive backend stopped" });
});

test("reports a binary that can't start", async () => {
  const sidecar = new Sidecar({ command: "/nonexistent/sidecar", args: [], log: () => {} });
  await assert.rejects(sidecar.ready);
  assert.equal(await sidecar.exited, null);
});

const real = join(import.meta.dirname, "../../src-tauri/target/debug/tunneldrive-sidecar");

test("talks to the real sidecar", { skip: !existsSync(real) && "no debug build" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "tunneldrive-ext-"));
  try {
    const sidecar = new Sidecar({
      command: real,
      args: ["--data-dir", join(dir, "data"), "--cache-dir", join(dir, "cache")],
      log: () => {},
    });
    assert.equal((await sidecar.ready).protocol, 1);
    await sidecar.call("history_add", { command: "ls" });
    assert.deepEqual(await sidecar.call("history_load", { limit: 5 }), ["ls"]);
    sidecar.dispose();
    assert.equal(await sidecar.exited, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
