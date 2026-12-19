// The one sidecar per window that the TunnelDrive terminals share.

import { constants } from "node:fs";
import { access, chmod } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import { sidecarCandidates } from "./binary.ts";
import { Sidecar } from "./sidecar.ts";

/** A backend that dies this soon after starting counts as a failed start. */
const QUICK_EXIT_MS = 10_000;
/** Failed starts in a row before giving up until the user restarts it. */
const MAX_QUICK_EXITS = 3;

export class Backend implements vscode.Disposable {
  private readonly context: vscode.ExtensionContext;
  private readonly output: vscode.LogOutputChannel;
  private readonly stopped = new vscode.EventEmitter<{ crashed: boolean }>();
  private current: Sidecar | undefined;
  private starting: Promise<Sidecar> | undefined;
  private quickExits = 0;

  /** Fires when the sidecar goes away (it died, or was restarted); its shells and channels are gone. */
  readonly onDidStop = this.stopped.event;

  constructor(context: vscode.ExtensionContext, output: vscode.LogOutputChannel) {
    this.context = context;
    this.output = output;
  }

  /** The running sidecar, started on first use and again after it dies. */
  get(): Promise<Sidecar> {
    if (this.current?.running) return this.current.ready.then(() => this.current!);
    this.starting ??= this.start().finally(() => (this.starting = undefined));
    return this.starting;
  }

  /** Ends the current sidecar (and its shells) and starts a new one. */
  restart(): Promise<Sidecar> {
    this.quickExits = 0;
    if (this.stop()) this.stopped.fire({ crashed: false });
    return this.get();
  }

  dispose(): void {
    this.stop();
    this.stopped.dispose();
  }

  /** Ends the current sidecar, if any; returns whether there was one. */
  private stop(): boolean {
    const sidecar = this.current;
    // Cleared first, so the exit isn't mistaken for a crash.
    this.current = undefined;
    sidecar?.dispose();
    return sidecar !== undefined;
  }

  private async start(): Promise<Sidecar> {
    if (this.quickExits >= MAX_QUICK_EXITS) {
      throw new Error(
        "The TunnelDrive backend keeps stopping. See the TunnelDrive output, " +
          "then run “TunnelDrive: Restart Backend”.",
      );
    }
    const command = await this.findBinary();
    const storage = this.context.globalStorageUri.fsPath;
    const sidecar = new Sidecar({
      command,
      args: ["--data-dir", join(storage, "data"), "--cache-dir", join(storage, "cache")],
      log: (line) => this.output.info(line),
    });
    const startedAt = Date.now();
    sidecar.exited.then(() => {
      if (this.current !== sidecar) return;
      this.current = undefined;
      this.quickExits = Date.now() - startedAt < QUICK_EXIT_MS ? this.quickExits + 1 : 0;
      this.stopped.fire({ crashed: true });
    });
    this.current = sidecar;
    const ready = await sidecar.ready;
    this.output.info(`backend ${ready.version} ready (${command})`);
    return sidecar;
  }

  private async findBinary(): Promise<string> {
    const candidates = sidecarCandidates(
      this.context.extensionPath,
      process.platform,
      vscode.workspace.getConfiguration("tunneldrive").get<string>("sidecarPath"),
      this.context.extensionMode === vscode.ExtensionMode.Development,
    );
    for (const path of candidates) {
      try {
        await access(path, constants.X_OK);
        return path;
      } catch {
        // Unpacking the .vsix can drop the executable bit; put it back.
        try {
          await access(path, constants.F_OK);
          await chmod(path, 0o755);
          return path;
        } catch {
          // Try the next one.
        }
      }
    }
    throw new Error(`TunnelDrive backend not found. Looked in: ${candidates.join(", ")}`);
  }
}
