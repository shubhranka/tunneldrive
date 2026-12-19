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
    const { settings, keys } = await this.refresh();
    const provider = settings.provider;
    const key = keys[provider];
    type Item = vscode.QuickPickItem & { run: () => Promise<string | undefined> };
    const toggle = (field: "autosuggest" | "autoFix" | "manualOnly") => async () => {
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

  private async removeKey(provider: ProviderKind): Promise<string> {
    await (await this.backend.get()).call("api_key_set", { provider, key: null });
    await this.refresh();
    return `${label(provider)} API key removed.`;
  }
}
