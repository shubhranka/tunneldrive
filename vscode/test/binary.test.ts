import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { sidecarCandidates } from "../src/binary.ts";

test("prefers the setting, then the bundled binary", () => {
  assert.deepEqual(sidecarCandidates("/ext", "darwin", " /opt/sidecar ", false), [
    "/opt/sidecar",
    join("/ext", "bin", "tunneldrive-sidecar"),
  ]);
});

test("adds the repo's debug build when developing", () => {
  assert.deepEqual(sidecarCandidates("/repo/vscode", "linux", "", true), [
    join("/repo/vscode", "bin", "tunneldrive-sidecar"),
    join("/repo", "src-tauri", "target", "debug", "tunneldrive-sidecar"),
  ]);
});

test("uses .exe on Windows", () => {
  assert.equal(
    sidecarCandidates("/ext", "win32", undefined, false)[0],
    join("/ext", "bin", "tunneldrive-sidecar.exe"),
  );
});
