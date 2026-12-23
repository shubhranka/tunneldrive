import { describe, expect, it } from "vitest";
import { newTab } from "../state/terminal";
import type { AiBlock, Block, Tab } from "../types";
import { restoredTab, SAVED_BLOCKS, SAVED_OUTPUT_LIMIT, snapshot } from "./tabs";

function command(id: string, extra: Partial<Block> = {}): Block {
  return { kind: "command", id, cwd: "~", command: "ls", output: "a\n", exitCode: 0, ...extra };
}

function tabWith(blocks: Tab["blocks"]): Tab {
  return { ...newTab("/home/me", "Learning"), blocks };
}

describe("snapshot", () => {
  it("keeps finished commands and answers, not running ones or agent steps", () => {
    const answer: AiBlock = {
      kind: "ai",
      id: "q",
      question: "hi",
      answer: "hello",
      status: "done",
    };
    const tab = tabWith([
      command("done"),
      answer,
      { ...answer, id: "streaming", status: "streaming" },
      { kind: "agent", id: "step", runId: "r", status: "done" },
      command("running", { exitCode: null }),
    ]);
    const saved = snapshot([tab], tab.id).tabs[0];
    expect(saved.title).toBe("Learning");
    expect(saved.blocks?.map((b) => b.id)).toEqual(["done", "q"]);
  });

  it("drops fix cards and caps the number of blocks and their output", () => {
    const blocks = Array.from({ length: SAVED_BLOCKS + 5 }, (_, i) => command(`b${i}`));
    blocks[blocks.length - 1] = command("big", {
      output: "line\n".repeat(SAVED_OUTPUT_LIMIT),
      fix: { status: "loading" },
    });
    const saved = snapshot([tabWith(blocks)], "").tabs[0].blocks!;
    expect(saved).toHaveLength(SAVED_BLOCKS);
    expect(saved[0].id).toBe("b5");
    const big = saved[saved.length - 1] as Block;
    expect(big.fix).toBeUndefined();
    expect(big.output.length).toBeLessThanOrEqual(SAVED_OUTPUT_LIMIT);
    expect(big.truncated).toBe(true);
  });
});

describe("restoredTab", () => {
  it("brings back the blocks with a fresh tab", () => {
    const tab = restoredTab({ title: "Learning", cwd: "/home/me", blocks: [command("b1")] });
    expect(tab.title).toBe("Learning");
    expect(tab.startCwd).toBe("/home/me");
    expect(tab.status).toBe("starting");
    expect(tab.blocks.map((b) => b.id)).toEqual(["b1"]);
  });

  it("skips malformed blocks and handles saves without blocks", () => {
    const bad = [{ kind: "command", id: "x" }, null, command("ok")] as unknown as Block[];
    expect(restoredTab({ title: "", blocks: bad }).blocks.map((b) => b.id)).toEqual(["ok"]);
    expect(restoredTab({ title: "" }).blocks).toEqual([]);
  });
});
