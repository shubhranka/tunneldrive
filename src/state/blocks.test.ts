import { describe, expect, it } from "vitest";
import type { PtyEvent } from "../lib/ipc";
import type { AiBlock, Tab } from "../types";
import { applyPtyEvents, lastCommand, OUTPUT_LIMIT } from "./blocks";

const baseTab: Tab = {
  id: "t",
  title: "",
  blocks: [],
  status: "starting",
  altScreen: false,
};

let n = 0;
const newId = () => `b${++n}`;
const cwd = { path: "/Users/me/api", display: "~/api" };

function apply(tab: Tab, events: PtyEvent[], now = 1000) {
  return applyPtyEvents(tab, events, now, newId);
}

const command = (tab: Tab) => lastCommand(tab)!;

describe("applyPtyEvents", () => {
  it("becomes ready at the first prompt and requests context", () => {
    const { tab, prompted } = apply(baseTab, [{ type: "prompt", cwd }]);
    expect(tab.status).toBe("ready");
    expect(tab.cwd).toBe("/Users/me/api");
    expect(tab.context?.cwd).toBe("~/api");
    expect(prompted).toBe(true);
  });

  it("builds a block from start, output and end", () => {
    const ready: Tab = {
      ...baseTab,
      status: "ready",
      context: { cwd: "~/api", git: { branch: "main", dirty: 0 } },
    };
    const started = apply(
      ready,
      [
        { type: "commandStart", command: "ls", cwd },
        { type: "output", data: "a\r\n" },
      ],
      1000,
    ).tab;
    expect(started.status).toBe("running");
    expect(started.blocks[0]).toMatchObject({
      command: "ls",
      cwd: "~/api",
      gitBranch: "main",
      output: "a\r\n",
      exitCode: null,
    });

    const done = apply(
      started,
      [
        { type: "output", data: "b\r\n" },
        { type: "commandEnd", exitCode: 2 },
      ],
      1450,
    ).tab;
    expect(done.status).toBe("ready");
    expect(done.blocks[0]).toMatchObject({ output: "a\r\nb\r\n", exitCode: 2, durationMs: 450 });
  });

  it("tags the block with where the command came from", () => {
    const tab = { ...baseTab, status: "ready" as const, pendingSource: "ai1:2" };
    const { tab: next } = apply(tab, [{ type: "commandStart", command: "ls", cwd }]);
    expect(command(next).source).toBe("ai1:2");
    expect(next.pendingSource).toBeUndefined();
  });

  it("falls back to the command the UI sent", () => {
    const tab = { ...baseTab, status: "ready" as const, pendingCommand: "make" };
    const { tab: next } = apply(tab, [{ type: "commandStart", command: null, cwd: null }]);
    expect(command(next).command).toBe("make");
    expect(next.pendingCommand).toBeUndefined();
  });

  it("routes full-screen output away from the block", () => {
    const running = apply({ ...baseTab, status: "ready" }, [
      { type: "commandStart", command: "vim", cwd },
    ]).tab;
    const { tab, altData } = apply(running, [
      { type: "altScreen", active: true },
      { type: "output", data: "\x1b[?1049hscreen" },
      { type: "altScreen", active: false },
      { type: "output", data: "after" },
    ]);
    expect(altData).toBe("\x1b[?1049hscreen");
    expect(tab.altScreen).toBe(false);
    expect(command(tab).output).toBe("after");
  });

  it("caps block output", () => {
    const running = apply({ ...baseTab, status: "ready" }, [
      { type: "commandStart", command: "yes", cwd },
    ]).tab;
    const big = "y\n".repeat(OUTPUT_LIMIT);
    const { tab } = apply(running, [{ type: "output", data: big }]);
    expect(command(tab).output.length).toBeLessThanOrEqual(OUTPUT_LIMIT);
    expect(command(tab).truncated).toBe(true);
  });

  it("closes the running block when the shell exits", () => {
    const running = apply({ ...baseTab, status: "ready" }, [
      { type: "commandStart", command: "exit 3", cwd },
    ]).tab;
    const { tab } = apply(running, [{ type: "exit", code: 3 }]);
    expect(tab.status).toBe("exited");
    expect(command(tab).exitCode).toBe(3);
  });

  it("keeps streaming into a command after an AI answer was added below it", () => {
    const running = apply({ ...baseTab, status: "ready" }, [
      { type: "commandStart", command: "npm test", cwd },
    ]).tab;
    const ask: AiBlock = { kind: "ai", id: "a", question: "?", answer: "", status: "streaming" };
    const withAsk = { ...running, blocks: [...running.blocks, ask] };
    const { tab } = apply(withAsk, [
      { type: "output", data: "ok" },
      { type: "commandEnd", exitCode: 0 },
    ]);
    expect(command(tab)).toMatchObject({ output: "ok", exitCode: 0 });
    expect(tab.blocks[1]).toBe(ask);
  });
});
