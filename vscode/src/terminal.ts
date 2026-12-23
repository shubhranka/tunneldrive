// TunnelDrive terminals in VS Code's terminal panel: the "TunnelDrive" entry in
// the new-terminal dropdown, and the command that opens one.

import * as vscode from "vscode";
import type { Backend } from "./backend.ts";
import type { SettingsView } from "./protocol.ts";
import { TerminalSession } from "./session.ts";

export const PROFILE_ID = "tunneldrive.terminal";

/** Builds TunnelDrive terminals and keeps track of the open ones. */
export class Terminals implements vscode.Disposable {
  private readonly backend: Backend;
  private readonly settings: () => SettingsView | undefined;
  private readonly setUpAi: () => void;
  private readonly sessions = new Map<vscode.Pseudoterminal, TerminalSession>();
  private readonly subscription: vscode.Disposable;

  constructor(backend: Backend, settings: () => SettingsView | undefined, setUpAi: () => void) {
    this.backend = backend;
    this.settings = settings;
    this.setUpAi = setUpAi;
    this.subscription = backend.onDidStop(() => {
      for (const session of this.sessions.values()) session.backendStopped();
    });
  }

  /** Options for a new TunnelDrive terminal starting in `cwd`. */
  options(cwd?: string): vscode.ExtensionTerminalOptions {
    const write = new vscode.EventEmitter<string>();
    const close = new vscode.EventEmitter<void>();
    const session = new TerminalSession({
      sidecar: () => this.backend.get(),
      settings: this.settings,
      write: (data) => write.fire(data),
      setUpAi: this.setUpAi,
      close: () => close.fire(),
      cwd,
    });
    const pty: vscode.Pseudoterminal = {
      onDidWrite: write.event,
      onDidClose: close.event,
      open: (size) => void session.open(size?.columns ?? 80, size?.rows ?? 24),
      close: () => {
        session.dispose();
        this.sessions.delete(pty);
        write.dispose();
        close.dispose();
      },
      handleInput: (data) => session.handleInput(data),
      setDimensions: (size) => session.setDimensions(size.columns, size.rows),
    };
    this.sessions.set(pty, session);
    return {
      name: "TunnelDrive",
      pty,
      iconPath: new vscode.ThemeIcon("sparkle"),
      isTransient: true,
    };
  }

  /** The session in the active terminal, if it's a TunnelDrive one. */
  active(): TerminalSession | undefined {
    const options = vscode.window.activeTerminal?.creationOptions;
    return options && "pty" in options ? this.sessions.get(options.pty) : undefined;
  }

  dispose(): void {
    this.subscription.dispose();
  }
}

/** Where a new terminal starts: the active editor's workspace folder, else the first one. */
export function startFolder(): string | undefined {
  const uri = vscode.window.activeTextEditor?.document.uri;
  const folder =
    (uri && vscode.workspace.getWorkspaceFolder(uri)) ?? vscode.workspace.workspaceFolders?.[0];
  return folder?.uri.scheme === "file" ? folder.uri.fsPath : undefined;
}
