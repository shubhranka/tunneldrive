import { beforeEach, describe, expect, it, vi } from "vitest";
import * as ipc from "../lib/ipc";
import { useTerminal } from "../state/terminal";
import { completePath } from "./complete";

vi.mock("../lib/ipc", async (original) => ({
  ...(await original<typeof ipc>()),
  inTauri: () => true,
  pathComplete: vi.fn(),
}));

const state = () => useTerminal.getState();
const tabId = () => state().tabs[0].id;
const reply = (input: string, matches: string[]) =>
  vi.mocked(ipc.pathComplete).mockResolvedValueOnce({ input, matches });

describe("completePath", () => {
  beforeEach(() => {
    useTerminal.setState({ activeTabId: tabId(), mode: "cmd" });
    state().updateTab(tabId(), (t) => ({ ...t, status: "ready", cwd: "/app" }));
  });

  it("completes the word before the cursor and keeps what follows", async () => {
    state().setInput("ls int -la");
    reply("ls internal/", ["internal/"]);
    expect(await completePath(tabId(), 6)).toBe(12);
    expect(ipc.pathComplete).toHaveBeenCalledWith("ls int", "/app");
    expect(state().input).toBe("ls internal/ -la");
  });

  it("lists the matches when there is nothing to add, until the next edit", async () => {
    state().setInput("cat a");
    reply("cat a", ["a.txt", "ab"]);
    expect(await completePath(tabId(), 5)).toBeNull();
    expect(state().completions).toEqual(["a.txt", "ab"]);
    state().setInput("cat ab");
    expect(state().completions).toEqual([]);
  });

  it("drops the answer when the input changed meanwhile", async () => {
    state().setInput("cat a");
    reply("cat a.txt ", ["a.txt"]);
    const done = completePath(tabId(), 5);
    state().setInput("cat b");
    expect(await done).toBeNull();
    expect(state().input).toBe("cat b");
  });
});
