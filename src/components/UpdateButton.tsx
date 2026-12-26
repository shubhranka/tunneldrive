import { useEffect, useState } from "react";
import { inTauri, updateRestart } from "../lib/ipc";
import { useTerminal } from "../state/terminal";
import styles from "./TabBar.module.css";

/** Offers a restart once a new version is downloaded. Asks again if commands are running. */
export function UpdateButton() {
  const version = useTerminal((s) => s.update);
  const running = useTerminal((s) => s.tabs.some((t) => t.status === "running"));
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!confirming) return;
    const id = setTimeout(() => setConfirming(false), 5000);
    return () => clearTimeout(id);
  }, [confirming]);

  if (!version) return null;
  const restart = () => {
    if (running && !confirming) return setConfirming(true);
    setConfirming(false);
    setError("");
    if (inTauri()) updateRestart().catch((e) => setError(String(e)));
  };
  const label = error
    ? "Update failed, try again"
    : confirming && running
      ? "This ends running commands. Restart?"
      : `Restart to update to ${version}`;
  return (
    <button className={styles.update} title={error || undefined} onClick={restart}>
      {label}
    </button>
  );
}
