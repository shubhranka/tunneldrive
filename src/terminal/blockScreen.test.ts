import { describe, expect, it } from "vitest";
import type { AnsiSegment } from "../lib/ansi";
import { BlockScreen, emulate } from "./blockScreen";

const size = { cols: 20, rows: 5 };
const text = (segments: AnsiSegment[]) => segments.map((s) => s.text).join("");

describe("emulate", () => {
  it("redraws lines moved to with the cursor (docker pull)", async () => {
    const raw =
      "Pulling from ros\r\n" +
      "\r\n\x1b[1A\x1b[2K\ra1: 10%\r\x1b[1B" +
      "\r\n\x1b[1A\x1b[2K\rb2: 5%\r\x1b[1B" +
      "\x1b[2A\x1b[2K\ra1: done\r\x1b[2B";
    expect(text(await emulate(raw, size))).toBe("Pulling from ros\na1: done\nb2: 5%");
  });

  it("handles absolute positioning, inserts and deletes", async () => {
    // Write two lines, jump back to row 1 column 3, delete 2 chars, insert "XY".
    const raw = "abcdef\r\nghijkl\x1b[1;3H\x1b[2P\x1b[2@XY";
    expect(text(await emulate(raw, size))).toBe("abXYef\nghijkl");
  });

  it("keeps a line wrapped at the terminal width as one line", async () => {
    const segments = await emulate("x".repeat(25) + "\r\nnext", size);
    expect(text(segments)).toBe("x".repeat(25) + "\nnext");
  });

  it("keeps colours, joining cells of the same style", async () => {
    const segments = await emulate("\x1b[31mFAIL\x1b[0m ok\x1b[38;2;1;2;3m!", size);
    expect(segments).toEqual([
      { text: "FAIL", style: expect.objectContaining({ fg: "var(--ansi-1)" }) },
      { text: " ok", style: {} },
      { text: "!", style: expect.objectContaining({ fg: "rgb(1, 2, 3)" }) },
    ]);
  });

  it("drops trailing blank lines", async () => {
    expect(text(await emulate("done\r\n\r\n", size))).toBe("done");
  });
});

describe("BlockScreen", () => {
  const feed = (screen: BlockScreen, raw: string) =>
    new Promise<string>((resolve) =>
      screen.feed(raw, size, () => resolve(text(screen.segments()))),
    );

  it("writes only what the output adds, so in-place redraws carry across chunks", async () => {
    const screen = new BlockScreen(size);
    expect(await feed(screen, "10%")).toBe("10%");
    expect(await feed(screen, "10%\r\x1b[K50%")).toBe("50%");
    screen.dispose();
  });

  it("follows output whose start was trimmed", async () => {
    const screen = new BlockScreen(size);
    await feed(screen, "one\r\ntwo\r\n");
    // The store dropped "one\r\n" to stay under its cap and appended "three".
    expect(await feed(screen, "two\r\nthree")).toBe("one\ntwo\nthree");
    screen.dispose();
  });
});
