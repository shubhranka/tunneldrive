import { useState } from "react";
import { apiKeySet, inTauri } from "../lib/ipc";
import { PROVIDERS } from "../lib/providers";
import { useTerminal } from "../state/terminal";
import { refreshSettings, updateAiSettings } from "../terminal/ai";
import type { AiSettings, KeySource, ProviderSettings } from "../types";
import { Dialog, dialogStyles } from "./Dialog";
import own from "./Settings.module.css";

const styles = { ...dialogStyles, ...own };

function KeyField({
  provider,
  source,
}: {
  provider: (typeof PROVIDERS)[number];
  source: KeySource;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const save = async (value: string | null) => {
    if (!inTauri()) return;
    setBusy(true);
    setError("");
    try {
      await apiKeySet(provider.kind, value);
      setKey("");
      await refreshSettings();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.field}>
      <label htmlFor="api-key">API key</label>
      {source === "keychain" ? (
        <div className={styles.keyRow}>
          <span className={styles.ok}>Saved in the keychain</span>
          <button className={styles.secondary} disabled={busy} onClick={() => save(null)}>
            Remove
          </button>
        </div>
      ) : (
        <>
          <div className={styles.keyRow}>
            <input
              id="api-key"
              type="password"
              className={styles.input}
              value={key}
              placeholder={
                source === "env" ? `Using $${provider.env}; paste a key to save it` : "Paste key"
              }
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setKey(e.target.value)}
            />
            <button
              className={styles.secondary}
              disabled={busy || !key.trim()}
              onClick={() => save(key)}
            >
              Save key
            </button>
          </div>
          <span className={styles.help}>Stored in your system keychain, never in a file.</span>
        </>
      )}
      {error && <span className={styles.error}>{error}</span>}
    </div>
  );
}

export function Settings() {
  const ai = useTerminal((s) => s.ai);
  const setOpen = useTerminal((s) => s.setSettingsOpen);
  const [draft, setDraft] = useState<AiSettings | null>(ai?.settings ?? null);
  const [error, setError] = useState("");

  if (!ai || !draft) return null;
  const current = PROVIDERS.find((p) => p.kind === draft.provider)!;
  const fields = draft[draft.provider];
  const close = () => setOpen(false);

  const update = (patch: Partial<ProviderSettings>) =>
    setDraft({ ...draft, [draft.provider]: { ...fields, ...patch } });

  const save = async () => {
    try {
      await updateAiSettings(draft);
      close();
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <Dialog title="AI settings" onClose={close}>
      <div role="group" aria-label="Provider" className={styles.providers}>
        {PROVIDERS.map((p) => (
          <button
            key={p.kind}
            aria-pressed={draft.provider === p.kind}
            className={
              draft.provider === p.kind ? `${styles.provider} ${styles.on}` : styles.provider
            }
            onClick={() => setDraft({ ...draft, provider: p.kind })}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className={styles.field}>
        <label htmlFor="strong-model">Model for answers</label>
        <input
          id="strong-model"
          className={styles.input}
          value={fields.strongModel}
          spellCheck={false}
          onChange={(e) => update({ strongModel: e.target.value })}
        />
      </div>
      <div className={styles.field}>
        <label htmlFor="fast-model">Fast model</label>
        <input
          id="fast-model"
          className={styles.input}
          value={fields.fastModel}
          spellCheck={false}
          onChange={(e) => update({ fastModel: e.target.value })}
        />
        <span className={styles.help}>For quick jobs such as autosuggest.</span>
      </div>
      <div className={styles.field}>
        <label htmlFor="base-url">Server URL</label>
        <input
          id="base-url"
          className={styles.input}
          value={fields.baseUrl}
          spellCheck={false}
          onChange={(e) => update({ baseUrl: e.target.value })}
        />
      </div>
      {current.env && (
        <KeyField key={current.kind} provider={current} source={ai.keys[current.kind] ?? null} />
      )}

      <label className={styles.check}>
        <input
          type="checkbox"
          checked={draft.manualOnly}
          onChange={(e) => setDraft({ ...draft, manualOnly: e.target.checked })}
        />
        Only send to the AI when I press a button
      </label>
      {draft.manualOnly && (
        <p className={styles.checkHelp}>
          Nothing is sent when a command fails or while you type. Asking, Suggest fix and agent
          tasks still work.
        </p>
      )}
      <label className={styles.check}>
        <input
          type="checkbox"
          disabled={draft.manualOnly}
          checked={draft.autoFix && !draft.manualOnly}
          onChange={(e) => setDraft({ ...draft, autoFix: e.target.checked })}
        />
        Suggest a fix when a command fails
      </label>
      <label className={styles.check}>
        <input
          type="checkbox"
          disabled={draft.manualOnly}
          checked={draft.autosuggest && !draft.manualOnly}
          onChange={(e) => setDraft({ ...draft, autosuggest: e.target.checked })}
        />
        Complete commands with AI as I type
      </label>
      {error && <p className={styles.error}>{error}</p>}
      <div className={styles.actions}>
        <button className={styles.ghost} onClick={close}>
          Cancel
        </button>
        <button className={styles.primary} onClick={save}>
          Save
        </button>
      </div>
    </Dialog>
  );
}
