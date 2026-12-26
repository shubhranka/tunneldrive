// Tab completion of file and folder names in the composer.
import { inTauri, pathComplete } from "../lib/ipc";
import { selectActiveTab, useTerminal } from "../state/terminal";
import { suggestFor } from "./suggest";

/**
 * Completes the path before `cursor`, or lists the matches when they don't agree
 * on more. Resolves to the new cursor position, or null when the text is unchanged.
 */
export async function completePath(tabId: string, cursor: number): Promise<number | null> {
  const { input } = useTerminal.getState();
  const { cwd } = selectActiveTab(useTerminal.getState());
  if (!inTauri() || !cwd) return null;
  const before = input.slice(0, cursor);
  const done = await pathComplete(before, cwd).catch((error) => {
    console.error("[TunnelDrive]", error);
    return null;
  });
  const s = useTerminal.getState();
  const tab = selectActiveTab(s);
  // Dropped if anything changed meanwhile.
  if (!done || tab.id !== tabId || tab.status !== "ready") return null;
  if (s.mode !== "cmd" || s.input !== input) return null;
  if (done.input === before) {
    useTerminal.setState({ completions: done.matches.length > 1 ? done.matches : [] });
    return null;
  }
  s.setInput(done.input + input.slice(cursor));
  if (cursor === input.length) suggestFor(tabId);
  return done.input.length;
}
