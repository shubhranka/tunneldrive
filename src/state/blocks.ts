import type { PtyEvent } from "../lib/ipc";
import { appendCapped } from "../lib/output";
import type { Block, Tab } from "../types";

/** Per-block output kept in memory. */
export const OUTPUT_LIMIT = 256 * 1024;

export type Applied = {
  tab: Tab;
  /** Output produced while a full-screen program owned the terminal. */
  altData: string;
  /** The shell showed a prompt, so context chips should be refreshed. */
  prompted: boolean;
};

function updateRunning(tab: Tab, fn: (b: Block) => Block): Tab {
  const last = tab.blocks[tab.blocks.length - 1];
  if (!last || last.exitCode !== null) return tab;
  return { ...tab, blocks: [...tab.blocks.slice(0, -1), fn(last)] };
}

function finish(tab: Tab, exitCode: number, now: number): Tab {
  return updateRunning(tab, (b) => ({
    ...b,
    exitCode,
    durationMs: b.startedAt === undefined ? undefined : now - b.startedAt,
  }));
}

export function applyPtyEvents(
  tab: Tab,
  events: PtyEvent[],
  now: number,
  newId: () => string,
): Applied {
  let altData = "";
  let prompted = false;

  for (const e of events) {
    switch (e.type) {
      case "commandStart": {
        const block: Block = {
          id: newId(),
          cwd: e.cwd?.display ?? tab.context?.cwd ?? "",
          gitBranch: tab.context?.git?.branch,
          command: e.command ?? tab.pendingCommand ?? "",
          output: "",
          exitCode: null,
          startedAt: now,
        };
        tab = {
          ...tab,
          status: "running",
          pendingCommand: undefined,
          blocks: [...tab.blocks, block],
        };
        break;
      }
      case "output":
        if (tab.altScreen) altData += e.data;
        else
          tab = updateRunning(tab, (b) => {
            const { output, truncated } = appendCapped(b.output, e.data, OUTPUT_LIMIT);
            return { ...b, output, truncated: b.truncated || truncated };
          });
        break;
      case "altScreen":
        tab = { ...tab, altScreen: e.active };
        break;
      case "commandEnd":
        tab = { ...finish(tab, e.exitCode, now), status: "ready", altScreen: false };
        break;
      case "prompt":
        prompted = true;
        tab = { ...tab, status: "ready" };
        if (e.cwd) {
          tab.cwd = e.cwd.path;
          tab.context = { ...tab.context, cwd: e.cwd.display };
        }
        break;
      case "exit":
        tab = { ...finish(tab, e.code ?? 1, now), status: "exited", altScreen: false };
        break;
    }
  }
  return { tab, altData, prompted };
}
