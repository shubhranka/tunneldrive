import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { aiSettingsSet, apiKeySet, inTauri } from "../lib/ipc";
import { PROVIDERS } from "../lib/providers";
import { useTerminal } from "../state/terminal";
import { refreshSettings } from "../terminal/ai";
import type { AiSettings, KeySource, ProviderSettings } from "../types";
import styles from "./Settings.module.css";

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
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => dialogRef.current?.focus(), []);

  if (!ai || !draft) return null;
  const current = PROVIDERS.find((p) => p.kind === draft.provider)!;
  const fields = draft[draft.provider];
  const close = () => setOpen(false);

  const update = (patch: Partial<ProviderSettings>) =>
    setDraft({ ...draft, [draft.provider]: { ...fields, ...patch } });

  const save = async () => {
    try {
      if (inTauri()) await aiSettingsSet(draft);
      useTerminal.getState().setAi({ ...ai, settings: draft });
      close();
    } catch (e) {
      setError(String(e));
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };

  return (
    <div className={styles.backdrop} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        className={styles.dialog}
        onKeyDown={onKeyDown}
      >
        <h2 id="settings-title" className={styles.title}>
          AI settings
        </h2>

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
            checked={draft.autoFix}
            onChange={(e) => setDraft({ ...draft, autoFix: e.target.checked })}
          />
          Suggest a fix when a command fails
        </label>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={draft.autosuggest}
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
      </div>
    </div>
  );
}
