import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as ipc from "../lib/ipc";
import { useTerminal } from "../state/terminal";
import type { Block } from "../types";
import { stopCommand } from "./sessions";

vi.mock("../lib/ipc", async (original) => ({
  ...(await original<typeof ipc>()),
  inTauri: () => true,
  ptyWrite: vi.fn(() => Promise.resolve()),
  ptyEndInput: vi.fn(() => Promise.resolve()),
  ptyTerminate: vi.fn(() => Promise.resolve()),
}));

const running: Block = {
  kind: "command",
  id: "b1",
  cwd: "~",
  command: "docker run -it ros",
  output: "",
  exitCode: null,
  startedAt: 0,
};

const tabId = () => useTerminal.getState().tabs[0].id;
const block = () => useTerminal.getState().tabs[0].blocks[0] as Block;

describe("stopCommand", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    useTerminal
      .getState()
      .updateTab(tabId(), (t) => ({ ...t, status: "running", blocks: [running] }));
  });
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
  });

  const finish = () =>
    useTerminal.getState().updateTab(tabId(), (t) => ({
      ...t,
      status: "ready",
      blocks: [{ ...running, exitCode: 130 }],
    }));

  it("sends only Ctrl-C when that works", () => {
    stopCommand(tabId(), "b1");
    expect(ipc.ptyWrite).toHaveBeenCalledWith(tabId(), "\x03");
    finish();
    vi.runAllTimers();
    expect(ipc.ptyEndInput).not.toHaveBeenCalled();
    expect(block().stuck).toBeUndefined();
  });

  it("ends the input next, then offers to kill it", () => {
    stopCommand(tabId(), "b1");
    vi.advanceTimersByTime(1000);
    expect(ipc.ptyEndInput).toHaveBeenCalledTimes(1);
    expect(block().stuck).toBeUndefined();
    vi.advanceTimersByTime(1000);
    expect(block().stuck).toBe(true);
    expect(ipc.ptyTerminate).not.toHaveBeenCalled();
    stopCommand(tabId(), "b1");
    expect(ipc.ptyTerminate).toHaveBeenCalledTimes(1);
  });

  it("ignores a command that already finished", () => {
    finish();
    stopCommand(tabId(), "b1");
    expect(ipc.ptyWrite).not.toHaveBeenCalled();
  });
});
