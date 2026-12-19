// Client for tunneldrive-sidecar's stdio protocol (see src-tauri/crates/sidecar/src/main.rs).
// Knows nothing about VS Code, so tests can drive it with a fake sidecar.

import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

/** The protocol version this extension speaks. */
export const PROTOCOL = 1;

export type Ready = { version: string; protocol: number };

export type SidecarOptions = {
  command: string;
  args: string[];
  /** Receives the sidecar's stderr and the client's own notes. */
  log: (line: string) => void;
};

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

type Message = {
  ready?: Ready;
  id?: number;
  ok?: unknown;
  error?: string;
  channel?: number;
  event?: unknown;
};

/** How long `dispose` waits for a clean exit before killing the process. */
const EXIT_GRACE_MS = 2000;

export class Sidecar {
  /** Resolves once the sidecar is up; rejects if it speaks another protocol or dies first. */
  readonly ready: Promise<Ready>;
  /** Resolves with the exit code (null when killed by a signal). */
  readonly exited: Promise<number | null>;

  private readonly child: ChildProcess;
  private readonly log: (line: string) => void;
  private readonly pending = new Map<number, Pending>();
  private readonly channels = new Map<number, (event: unknown) => void>();
  private nextId = 1;
  private nextChannel = 1;
  private alive = true;

  constructor(options: SidecarOptions) {
    this.log = options.log;
    this.child = spawn(options.command, options.args, { stdio: ["pipe", "pipe", "pipe"] });

    let settle: { resolve: (r: Ready) => void; reject: (e: Error) => void } | undefined;
    this.ready = new Promise((resolve, reject) => (settle = { resolve, reject }));
    // Callers may never await `ready`; don't let a failed start crash the host.
    this.ready.catch(() => {});

    this.exited = new Promise((resolve) => {
      this.child.on("error", (error) => {
        this.log(`could not start ${options.command}: ${error.message}`);
        this.stopped(new Error(`TunnelDrive backend could not start: ${error.message}`));
        settle?.reject(error);
        resolve(null);
      });
      this.child.on("exit", (code, signal) => {
        this.log(`backend exited (${signal ?? `code ${code}`})`);
        this.stopped(new Error("TunnelDrive backend stopped"));
        settle?.reject(new Error("TunnelDrive backend stopped before it was ready"));
        resolve(code);
      });
    });

    // Writing after the process died fails with EPIPE; the exit handler reports it.
    this.child.stdin!.on("error", () => {});
    createInterface({ input: this.child.stderr! }).on("line", this.log);
    createInterface({ input: this.child.stdout! }).on("line", (line) => {
      let message: Message;
      try {
        message = JSON.parse(line);
      } catch {
        return this.log(`unreadable line from backend: ${line}`);
      }
      if (message.ready) {
        if (message.ready.protocol === PROTOCOL) {
          settle?.resolve(message.ready);
        } else {
          settle?.reject(
            new Error(
              `TunnelDrive backend ${message.ready.version} speaks protocol ` +
                `${message.ready.protocol}, but this extension needs ${PROTOCOL}`,
            ),
          );
          this.dispose();
        }
      } else if (message.channel !== undefined) {
        this.channels.get(message.channel)?.(message.event);
      } else if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error !== undefined) pending?.reject(new Error(message.error));
        else pending?.resolve(message.ok ?? null);
      }
    });
  }

  get running(): boolean {
    return this.alive;
  }

  /** Registers a listener for a streaming command; pass the id to `call`. */
  openChannel(onEvent: (event: unknown) => void): number {
    const channel = this.nextChannel++;
    this.channels.set(channel, onEvent);
    return channel;
  }

  /** Stops events on these channels; shells streaming to them are ended. */
  closeChannels(channels: number[]): void {
    const open = channels.filter((c) => this.channels.delete(c));
    if (open.length > 0 && this.alive) {
      this.call("channel_close", { channels: open }).catch(() => {});
    }
  }

  /** Runs a command; the arguments are those the app's Tauri command takes. */
  call<T = unknown>(cmd: string, args: object = {}, channel?: number): Promise<T> {
    if (!this.alive) return Promise.reject(new Error("TunnelDrive backend stopped"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.child.stdin!.write(JSON.stringify({ id, cmd, args, channel }) + "\n");
    });
  }

  /** Closes stdin, which ends the shells and exits; kills it if that takes too long. */
  dispose(): void {
    if (!this.alive) return;
    this.child.stdin!.end();
    const timer = setTimeout(() => this.child.kill(), EXIT_GRACE_MS);
    this.exited.then(() => clearTimeout(timer));
  }

  private stopped(error: Error): void {
    this.alive = false;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    this.channels.clear();
  }
}
