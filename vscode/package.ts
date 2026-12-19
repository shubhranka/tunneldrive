// Builds a .vsix for one platform: the release sidecar for that platform in
// bin/, the minified extension, then `vsce package --target`.
//
//   node package.ts                       this machine's platform
//   node package.ts --target linux-x64    another one (its Rust target must be installed)

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

/** VS Code platform → Rust target. Windows isn't supported yet (no PowerShell integration). */
const RUST_TARGETS: Record<string, string> = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
};

const flag = process.argv.indexOf("--target");
const target = flag === -1 ? `${process.platform}-${process.arch}` : process.argv[flag + 1];
const rustTarget = RUST_TARGETS[target];
if (!rustTarget) {
  console.error(
    `Unsupported target ${target}. Choose one of: ${Object.keys(RUST_TARGETS).join(", ")}`,
  );
  process.exit(2);
}

const root = import.meta.dirname;
const run = (command: string, args: string[], cwd = root) =>
  execFileSync(command, args, { cwd, stdio: "inherit" });

run(
  "cargo",
  ["build", "--release", "-p", "tunneldrive-sidecar", "--target", rustTarget],
  join(root, "../src-tauri"),
);

const bin = join(root, "bin");
rmSync(bin, { recursive: true, force: true });
mkdirSync(bin);
const sidecar = join(bin, "tunneldrive-sidecar");
copyFileSync(join(root, "../src-tauri/target", rustTarget, "release/tunneldrive-sidecar"), sidecar);
chmodSync(sidecar, 0o755);

run(process.execPath, ["build.ts", "--production"]);

const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const out = `tunneldrive-${version}-${target}.vsix`;
run(join(root, "node_modules/.bin/vsce"), ["package", "--target", target, "--out", out]);
console.log(`Built ${out}`);
