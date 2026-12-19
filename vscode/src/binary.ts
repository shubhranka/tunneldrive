// Where to find the sidecar binary.

import { join } from "node:path";

/**
 * Places to look, in order: the `tunneldrive.sidecarPath` setting, the binary
 * packaged in the extension's bin/, and (when developing the extension) the
 * debug build in the repo's src-tauri/target.
 */
export function sidecarCandidates(
  extensionPath: string,
  platform: NodeJS.Platform,
  setting: string | undefined,
  development: boolean,
): string[] {
  const name = platform === "win32" ? "tunneldrive-sidecar.exe" : "tunneldrive-sidecar";
  const candidates = [];
  if (setting?.trim()) candidates.push(setting.trim());
  candidates.push(join(extensionPath, "bin", name));
  if (development) {
    candidates.push(join(extensionPath, "..", "src-tauri", "target", "debug", name));
  }
  return candidates;
}
