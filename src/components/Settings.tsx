import { useState } from "react";
import { apiKeySet, hiddenValueAdd, hiddenValuesClear, inTauri } from "../lib/ipc";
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

/** Exact values to hide from the AI. They go to the keychain; only their count comes back. */
function HiddenValues({ count }: { count: number }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (action: () => Promise<void>) => {
    if (!inTauri()) return;
    setBusy(true);
    setError("");
    try {
      await action();
      setValue("");
      await refreshSettings();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.field}>
      <label htmlFor="hidden-value">Also hide these exact values</label>
      <div className={styles.keyRow}>
        <input
          id="hidden-value"
          type="password"
          className={styles.input}
          value={value}
          placeholder="A password or other secret"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
        />
        <button
          className={styles.secondary}
          disabled={busy || !value.trim()}
          onClick={() => run(() => hiddenValueAdd(value))}
        >
          Add
        </button>
      </div>
      <div className={styles.keyRow}>
        <span className={styles.help}>
          {count === 0
            ? "None yet. Stored in your system keychain, never in a file."
            : `${count} value${count === 1 ? "" : "s"} in your keychain.`}
        </span>
        {count > 0 && (
          <button
            className={styles.secondary}
            disabled={busy}
            onClick={() => run(hiddenValuesClear)}
          >
            Remove all
          </button>
        )}
      </div>
      {error && <span className={styles.error}>{error}</span>}
    </div>
  );
}

export function Settings() {
  const ai = useTerminal((s) => s.ai);
  const setOpen = useTerminal((s) => s.setSettingsOpen);
  const [draft, setDraft] = useState<AiSettings | null>(ai?.settings ?? null);
  // Edited as text so blank lines can be typed; split into patterns on save.
  const [patterns, setPatterns] = useState((ai?.settings.hidePatterns ?? []).join("\n"));
  const [commands, setCommands] = useState((ai?.settings.hideCommands ?? []).join("\n"));
  const [error, setError] = useState("");

  if (!ai || !draft) return null;
  const current = PROVIDERS.find((p) => p.kind === draft.provider)!;
  const fields = draft[draft.provider];
  const close = () => setOpen(false);

  const update = (patch: Partial<ProviderSettings>) =>
    setDraft({ ...draft, [draft.provider]: { ...fields, ...patch } });

  const save = async () => {
    try {
      const lines = (text: string) =>
        text
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
      await updateAiSettings({
        ...draft,
        hidePatterns: lines(patterns),
        hideCommands: lines(commands),
      });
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
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={draft.maskSecrets}
          onChange={(e) => setDraft({ ...draft, maskSecrets: e.target.checked })}
        />
        Hide secrets from the AI
      </label>
      <p className={styles.checkHelp}>
        API keys, tokens, private keys, passwords in URLs and values like API_KEY=… are replaced
        with placeholders before anything is sent, and put back in the reply.
      </p>
      {draft.maskSecrets && (
        <>
          <div className={styles.field}>
            <label htmlFor="hide-commands">Your commands that take a secret</label>
            <textarea
              id="hide-commands"
              className={`${styles.input} ${styles.textarea}`}
              value={commands}
              placeholder={"mytool login -k {secret}\nacme --pin={secret}\nMYAPP_PIN={secret}"}
              spellCheck={false}
              onChange={(e) => setCommands(e.target.value)}
            />
            <span className={styles.help}>
              One per line, written as you'd type it with {"{secret}"} where the secret goes. Use *
              for anything else, like -u *:{"{secret}"}.
            </span>
          </div>
          <div className={styles.field}>
            <label htmlFor="hide-patterns">Also hide text matching</label>
            <textarea
              id="hide-patterns"
              className={`${styles.input} ${styles.textarea}`}
              value={patterns}
              placeholder={"One regular expression per line, e.g. corp-[0-9]{6}"}
              spellCheck={false}
              onChange={(e) => setPatterns(e.target.value)}
            />
            <span className={styles.help}>
              With a group in parentheses, only that part is hidden.
            </span>
          </div>
          <HiddenValues count={ai.hiddenValues ?? 0} />
        </>
      )}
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
