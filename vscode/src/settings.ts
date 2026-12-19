// The AI settings, kept in the extension's own database, and the quick pick
// that changes them. API keys are shared with the app through the keychain.

import * as vscode from "vscode";
import type { Backend } from "./backend.ts";
import type { AiSettings, ProviderKind, ProviderSettings, SettingsView } from "./protocol.ts";

const PROVIDERS: { kind: ProviderKind; label: string }[] = [
  { kind: "claude", label: "Claude" },
  { kind: "openai", label: "OpenAI" },
  { kind: "ollama", label: "Ollama" },
];

const label = (kind: ProviderKind) => PROVIDERS.find((p) => p.kind === kind)!.label;
const onOff = (on: boolean) => (on ? "on" : "off");

export class Settings {
  private readonly backend: Backend;
  /** As last loaded; sessions read it when deciding whether to ask the AI. */
  view: SettingsView | undefined;

  constructor(backend: Backend) {
    this.backend = backend;
  }

  async refresh(): Promise<SettingsView> {
    const sidecar = await this.backend.get();
    this.view = await sidecar.call<SettingsView>("ai_settings_get");
    return this.view;
  }

  /** Shows the settings and applies the chosen change. */
  async edit(): Promise<void> {
    const { settings, keys, hiddenValues } = await this.refresh();
    const provider = settings.provider;
    const key = keys[provider];
    type Item = vscode.QuickPickItem & { run: () => Promise<string | undefined> };
    const toggle =
      (field: "autosuggest" | "autoFix" | "manualOnly" | "maskSecrets") => async () => {
        await this.save({ ...settings, [field]: !settings[field] });
        return undefined;
      };
    const items: Item[] = [
      {
        label: "Provider",
        description: label(provider),
        run: () => this.chooseProvider(settings),
      },
      ...(provider === "ollama"
        ? []
        : [
            {
              label: `${label(provider)} API key`,
              description: key
                ? `set (${key === "env" ? "environment variable" : "keychain"})`
                : "not set",
              run: () => this.setKey(provider),
            },
          ]),
      ...(key === "keychain"
        ? [{ label: `Remove ${label(provider)} API key`, run: () => this.removeKey(provider) }]
        : []),
      {
        label: "Strong model",
        description: settings[provider].strongModel,
        detail: "Answers, suggested fixes and agent steps",
        run: () => this.setField(settings, "strongModel", "Strong model"),
      },
      {
        label: "Fast model",
        description: settings[provider].fastModel,
        detail: "Completing commands as you type",
        run: () => this.setField(settings, "fastModel", "Fast model"),
      },
      {
        label: "Server address",
        description: settings[provider].baseUrl,
        detail: "For a proxy, a compatible endpoint or a remote Ollama",
        run: () => this.setField(settings, "baseUrl", "Server address"),
      },
      {
        label: "Complete commands with AI as I type",
        description: onOff(settings.autosuggest),
        run: toggle("autosuggest"),
      },
      {
        label: "Suggest a fix when a command fails",
        description: onOff(settings.autoFix),
        run: toggle("autoFix"),
      },
      {
        label: "Only contact the AI when I ask",
        description: onOff(settings.manualOnly),
        detail: "Overrides the two above",
        run: toggle("manualOnly"),
      },
      {
        label: "Hide secrets from the AI",
        description: onOff(settings.maskSecrets),
        detail: "Keys, tokens and passwords become placeholders; replies get the real values back",
        run: toggle("maskSecrets"),
      },
      ...(settings.maskSecrets
        ? [
            {
              label: "Commands with secrets",
              description: String(settings.hideCommands.length),
              detail: "Your own tools, like mytool login -k {secret}",
              run: () => this.editCommands(settings),
            },
            {
              label: "Patterns to hide",
              description: String(settings.hidePatterns.length),
              detail: "Regular expressions for secrets TunnelDrive doesn't recognise",
              run: () => this.editPatterns(settings),
            },
            {
              label: "Values to hide",
              description: String(hiddenValues),
              detail: "Exact secrets, kept in the system keychain",
              run: () => this.editValues(hiddenValues),
            },
          ]
        : []),
    ];
    const picked = await vscode.window.showQuickPick(items, { title: "TunnelDrive AI Settings" });
    const done = await picked?.run();
    if (done) vscode.window.showInformationMessage(done);
  }

  /** Edits one of the current provider's models or its server address. */
  private async setField(
    settings: AiSettings,
    field: keyof ProviderSettings,
    title: string,
  ): Promise<string | undefined> {
    const provider = settings.provider;
    const current = settings[provider][field];
    const value = await vscode.window.showInputBox({
      title: `${label(provider)} ${title.toLowerCase()}`,
      value: current,
      prompt:
        field === "baseUrl"
          ? "Leave the default unless you use a proxy or another server"
          : "The model's id, as the provider names it",
      validateInput: (v) => (v.trim() ? undefined : "Can't be empty"),
      ignoreFocusOut: true,
    });
    const next = value?.trim();
    if (!next || next === current) return undefined;
    await this.save({ ...settings, [provider]: { ...settings[provider], [field]: next } });
    return `${label(provider)} ${title.toLowerCase()}: ${next}`;
  }

  private async save(settings: AiSettings): Promise<void> {
    await (await this.backend.get()).call("ai_settings_set", { settings });
    await this.refresh();
  }

  private async chooseProvider(settings: AiSettings): Promise<string | undefined> {
    const picked = await vscode.window.showQuickPick(
      PROVIDERS.map((p) => ({
        label: p.label,
        // Not `kind`: QuickPickItem uses that for separators.
        provider: p.kind,
        picked: p.kind === settings.provider,
      })),
      { title: "AI provider" },
    );
    if (!picked) return undefined;
    await this.save({ ...settings, provider: picked.provider });
    if (picked.provider !== "ollama" && !this.view?.keys[picked.provider]) {
      return this.setKey(picked.provider);
    }
    return `TunnelDrive now uses ${picked.label}.`;
  }

  private async setKey(provider: ProviderKind): Promise<string | undefined> {
    const key = await vscode.window.showInputBox({
      title: `${label(provider)} API key`,
      prompt: "Stored in the system keychain, shared with the TunnelDrive app",
      password: true,
      ignoreFocusOut: true,
    });
    if (!key?.trim()) return undefined;
    await (await this.backend.get()).call("api_key_set", { provider, key: key.trim() });
    await this.refresh();
    return `${label(provider)} API key saved.`;
  }

  private editPatterns(settings: AiSettings): Promise<string | undefined> {
    return this.editList(settings, "hidePatterns", {
      title: "Patterns to hide",
      noun: "pattern",
      prompt: "A regular expression. With a group in parentheses, only that part is hidden.",
      placeHolder: "corp-[0-9]{6}",
      validate: (v) => {
        try {
          new RegExp(v);
          return undefined;
        } catch (e) {
          return e instanceof Error ? e.message : String(e);
        }
      },
      added: (v) => `Hiding text matching “${v}”.`,
    });
  }

  private editCommands(settings: AiSettings): Promise<string | undefined> {
    return this.editList(settings, "hideCommands", {
      title: "Commands with secrets",
      noun: "command",
      prompt:
        "Write it as you'd type it, with {secret} where the secret goes and * for anything else",
      placeHolder: "mytool login -k {secret}",
      validate: (v) =>
        v.split("{secret}").length === 2
          ? undefined
          : "Put {secret} in once, where the secret goes",
      added: (v) => `The secret in “${v}” will be hidden.`,
    });
  }

  /** A list setting: pick an entry to remove it, or add one. The backend checks entries when saved. */
  private async editList(
    settings: AiSettings,
    field: "hidePatterns" | "hideCommands",
    text: {
      title: string;
      noun: string;
      prompt: string;
      placeHolder: string;
      validate: (value: string) => string | undefined;
      added: (value: string) => string;
    },
  ): Promise<string | undefined> {
    const entries = settings[field];
    type Item = vscode.QuickPickItem & { entry?: string };
    const items: Item[] = [
      { label: `$(add) Add a ${text.noun}…` },
      ...entries.map((entry) => ({ label: entry, description: "remove", entry })),
    ];
    const picked = await vscode.window.showQuickPick(items, {
      title: text.title,
      placeHolder: `Pick a ${text.noun} to remove it`,
    });
    if (!picked) return undefined;
    if (picked.entry !== undefined) {
      await this.save({ ...settings, [field]: entries.filter((e) => e !== picked.entry) });
      return `Removed “${picked.entry}”.`;
    }
    const value = await vscode.window.showInputBox({
      title: text.title,
      prompt: text.prompt,
      placeHolder: text.placeHolder,
      ignoreFocusOut: true,
      validateInput: (v) => (v.trim() ? text.validate(v.trim()) : "Can't be empty"),
    });
    if (!value?.trim()) return undefined;
    await this.save({ ...settings, [field]: [...entries, value.trim()] });
    return text.added(value.trim());
  }

  private async editValues(count: number): Promise<string | undefined> {
    const add = { label: "$(add) Add a value…" };
    const clear = { label: "$(trash) Remove all", description: `${count} stored` };
    const picked = await vscode.window.showQuickPick(count ? [add, clear] : [add], {
      title: "Values to hide",
    });
    const sidecar = await this.backend.get();
    if (picked === clear) {
      await sidecar.call("hidden_values_clear");
      await this.refresh();
      return "Removed the values to hide.";
    }
    if (picked !== add) return undefined;
    const value = await vscode.window.showInputBox({
      title: "Value to hide",
      prompt: "Stored in the system keychain; replaced wherever it appears before anything is sent",
      password: true,
      ignoreFocusOut: true,
    });
    if (!value?.trim()) return undefined;
    await sidecar.call("hidden_value_add", { value });
    await this.refresh();
    return "Value added. It won't be sent to the AI.";
  }

  private async removeKey(provider: ProviderKind): Promise<string> {
    await (await this.backend.get()).call("api_key_set", { provider, key: null });
    await this.refresh();
    return `${label(provider)} API key removed.`;
  }
}
