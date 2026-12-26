// Downloads new versions in the background; the tab bar then offers a restart.
import { inTauri, updateFetch } from "../lib/ipc";
import { useTerminal } from "../state/terminal";

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

let watching = false;

/** Checks for a new version now and every few hours until one is downloaded. */
export function watchForUpdates() {
  if (!inTauri() || watching) return;
  watching = true;
  const check = async () => {
    try {
      const update = await updateFetch();
      if (update) return useTerminal.setState({ update });
    } catch (error) {
      // Offline, or a release still being uploaded: the next check may work.
      console.error("[TunnelDrive]", error);
    }
    setTimeout(check, CHECK_EVERY_MS);
  };
  check();
}
