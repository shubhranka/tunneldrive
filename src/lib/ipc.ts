// Typed wrappers over the Rust commands in src-tauri/src/pty.rs.
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { ContextChips, ShellKind } from "../types";

export type Cwd = { path: string; display: string };

export type PtyEvent =
  | { type: "output"; data: string }
  | { type: "commandStart"; command: string | null; cwd: Cwd | null }
  | { type: "commandEnd"; exitCode: number }
  | { type: "prompt"; cwd: Cwd | null }
  | { type: "altScreen"; active: boolean }
  | { type: "exit"; code: number | null };

/** False in a plain browser (`npm run dev`) and in tests, where the UI shows mock data. */
export const inTauri = isTauri;

export function ptySpawn(
  sessionId: string,
  cols: number,
  rows: number,
  onEvents: (events: PtyEvent[]) => void,
): Promise<ShellKind> {
  const onEvent = new Channel<PtyEvent[]>();
  onEvent.onmessage = onEvents;
  return invoke("pty_spawn", { sessionId, cols, rows, onEvent });
}

export function ptyWrite(sessionId: string, data: string): Promise<void> {
  return invoke("pty_write", { sessionId, data });
}

export function ptyResize(sessionId: string, cols: number, rows: number): Promise<void> {
  return invoke("pty_resize", { sessionId, cols, rows });
}

export function ptyKill(sessionId: string): Promise<void> {
  return invoke("pty_kill", { sessionId });
}

export function shellContext(sessionId: string, cwd: string): Promise<ContextChips> {
  return invoke("shell_context", { sessionId, cwd });
}
