// The AI settings, kept in the extension's own database, and the quick picks
// that change them. API keys are kept in VS Code's secret storage (see backend.ts).

import * as vscode from "vscode";
import type { Backend } from "./backend.ts";
import { aiUsable, needsKey } from "./protocol.ts";
import type { AiSettings, ProviderKind, SettingsView } from "./protocol.ts";

const PROVIDERS: { kind: ProviderKind; label: string; detail: string }[] = [
  { kind: "claude", label: "Claude", detail: "Anthropic's models, with an API key" },
  {
    kind: "openai",
    label: "OpenAI or compatible",
    detail: "OpenAI, OpenRouter, Groq, LM Studio, vLLM or any server with the OpenAI API",
  },
  { kind: "ollama", label: "Ollama", detail: "Local models, no key needed" },
];

/** Well-known servers that speak the OpenAI API. */
const SERVERS: { label: string; url: string }[] = [
  { label: "OpenAI", url: "https://api.openai.com/v1" },
  { label: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { label: "Groq", url: "https://api.groq.com/openai/v1" },
  { label: "LM Studio", url: "http://localhost:1234/v1" },
  { label: "vLLM", url: "http://localhost:8000/v1" },
];

const label = (kind: ProviderKind) => PROVIDERS.find((p) => p.kind === kind)!.label;
const onOff = (on: boolean) => (on ? "on" : "off");
const serverName = (url: string) => SERVERS.find((s) => s.url === url)?.label ?? url;

type ModelField = "strongModel" | "fastModel";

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

  /**
   * Walks through setting up a provider when the AI can't be used yet;
   * otherwise shows the settings, coming back after each change until Esc.
   */
  async edit(): Promise<void> {
    if (!aiUsable(await this.refresh())) {
      const done = await this.setUp();
      if (done) vscode.window.showInformationMessage(done);
      return;
    }
    let done: string | undefined;
    for (;;) {
      const picked = await this.menu(done);
      if (!picked) return;
      done = await picked.run();
    }
  }

  private menu(done?: string) {
    const { settings, keys, hiddenValues } = this.view!;
    const provider = settings.provider;
    const current = settings[provider];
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
        description:
          provider === "openai"
            ? `${label(provider)} · ${serverName(current.baseUrl)}`
            : label(provider),
        detail: "Choose a provider and set it up",
        run: () => this.setUp(),
      },
      ...(provider === "ollama"
        ? []
        : [
            {
              label: "API key",
              description: key
                ? key === "env"
                  ? "set (environment variable)"
                  : "set"
                : needsKey(settings)
                  ? "not set"
                  : "not set (not needed by every server)",
              run: () => this.setKey(settings),
            },
          ]),
      ...(key === "keychain"
        ? [{ label: "Remove API key", run: () => this.removeKey(provider) }]
        : []),
      {
        label: "Strong model",
        description: current.strongModel,
        detail: "Answers, suggested fixes and agent steps",
        run: () => this.setModel(settings, "strongModel"),
      },
      {
        label: "Fast model",
        description: current.fastModel,
        detail: "Completing commands as you type",
        run: () => this.setModel(settings, "fastModel"),
      },
      {
        label: "Server address",
        description: current.baseUrl,
        detail:
          provider === "openai"
            ? "OpenAI, OpenRouter, a local server, or any other with the OpenAI API"
            : "For a proxy or a remote Ollama",
        run: () => (provider === "openai" ? this.configure(settings) : this.setServer(settings)),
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
              detail: "Exact secrets, kept in VS Code's secret storage",
              run: () => this.editValues(hiddenValues),
            },
          ]
        : []),
    ];
    return vscode.window.showQuickPick(items, {
      title: "TunnelDrive AI Settings",
      // The result of the last change, in place of a notification.
      placeHolder: done,
    });
  }

  /** Picks a provider, then sets up what it needs. */
  private async setUp(): Promise<string | undefined> {
    const { settings } = this.view!;
    const picked = await vscode.window.showQuickPick(
      PROVIDERS.map((p) => ({
        label: p.label,
        detail: p.detail,
        // Not `kind`: QuickPickItem uses that for separators.
        provider: p.kind,
        description: p.kind === settings.provider ? "current" : undefined,
      })),
      { title: "TunnelDrive AI: choose a provider", ignoreFocusOut: true },
    );
    if (!picked) return undefined;
    return this.configure({ ...settings, provider: picked.provider });
  }

  /**
   * Sets up the provider in `settings` step by step: the server (OpenAI or
   * compatible), the API key, and models the server actually has.
   */
  private async configure(settings: AiSettings): Promise<string | undefined> {
    const provider = settings.provider;
    let next = settings;
    if (provider === "openai") {
      const baseUrl = await this.chooseServer(next.openai.baseUrl);
      if (!baseUrl) return undefined;
      next = { ...next, openai: { ...next.openai, baseUrl } };
    }
    await this.save(next);
    const hasKey = !!this.view!.keys[provider];
    // A different server usually means a different key.
    const askKey =
      provider === "openai" ? next.openai.baseUrl !== settings.openai.baseUrl || !hasKey : !hasKey;
    if (provider !== "ollama" && askKey) {
      const saved = await this.setKey(next);
      if (!saved && needsKey(next) && !this.view!.keys[provider]) return undefined;
    }
    const models = await this.models(next);
    const current = next[provider];
    const fits = (model: string) => (models ? models.includes(model) : true);
    // Keep models the server has; with no list, trust the defaults of the provider's own servers.
    const ask =
      (models && !(fits(current.strongModel) && fits(current.fastModel))) ||
      (!models && provider === "openai" && !needsKey(next));
    if (ask) {
      const strong = await this.pickModel(next, "strongModel", models);
      if (!strong) return undefined;
      const fast = await this.pickModel(next, "fastModel", models, strong);
      if (!fast) return undefined;
      next = { ...next, [provider]: { ...current, strongModel: strong, fastModel: fast } };
      await this.save(next);
    }
    const where = provider === "openai" ? ` at ${serverName(next.openai.baseUrl)}` : "";
    return `TunnelDrive now uses ${next[provider].strongModel}${where}. Type ? and a question in a TunnelDrive terminal to try it.`;
  }

  /** A well-known server, or any other address. */
  private async chooseServer(current: string): Promise<string | undefined> {
    type Item = vscode.QuickPickItem & { url?: string };
    const items: Item[] = [
      ...(SERVERS.some((s) => s.url === current)
        ? []
        : [{ label: current, description: "current", url: current }]),
      ...SERVERS.map((s) => ({
        label: s.label,
        description: s.url === current ? `${s.url} · current` : s.url,
        url: s.url,
      })),
      { label: "$(edit) Other server…", detail: "Any server with the OpenAI Chat Completions API" },
    ];
    const picked = await vscode.window.showQuickPick(items, {
      title: "OpenAI or compatible: which server?",
      ignoreFocusOut: true,
    });
    if (!picked) return undefined;
    if (picked.url) return picked.url;
    return this.askUrl("Server address", current, "Its base URL, usually ending in /v1");
  }

  private async askUrl(title: string, value: string, prompt: string) {
    const url = await vscode.window.showInputBox({
      title,
      value,
      prompt,
      placeHolder: "http://localhost:8080/v1",
      ignoreFocusOut: true,
      validateInput: (v) =>
        /^https?:\/\/\S+$/.test(v.trim()) ? undefined : "Starts with http:// or https://",
    });
    return url?.trim().replace(/\/+$/, "") || undefined;
  }

  /** The models the provider's server offers, or nothing when it can't say. */
  private async models(settings: AiSettings): Promise<string[] | undefined> {
    const provider = settings.provider;
    const list = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: "Asking the server for its models" },
      async () => {
        try {
          const sidecar = await this.backend.get();
          const baseUrl = settings[provider].baseUrl;
          return await sidecar.call<string[]>("ai_models", { provider, baseUrl });
        } catch {
          return undefined;
        }
      },
    );
    return list?.length ? list : undefined;
  }

  /** Picks a model from the server's list, or types one. `strong`: offered for the fast model too. */
  private async pickModel(
    settings: AiSettings,
    field: ModelField,
    models: string[] | undefined,
    strong?: string,
  ): Promise<string | undefined> {
    const current = settings[settings.provider][field];
    const title = field === "strongModel" ? "Strong model" : "Fast model";
    const detail =
      field === "strongModel"
        ? "For answers, suggested fixes and agent steps"
        : "For completing commands as you type; a small, quick one works best";
    if (!models) return this.typeModel(title, current);
    type Item = vscode.QuickPickItem & { model?: string };
    const items: Item[] = [
      ...(strong
        ? [{ label: strong, description: "same as the strong model", model: strong }]
        : []),
      ...models
        .filter((m) => m !== strong)
        .map((m) => ({ label: m, description: m === current ? "current" : undefined, model: m })),
      { label: "$(edit) Type a model id…" },
    ];
    const picked = await vscode.window.showQuickPick(items, {
      title,
      placeHolder: detail,
      matchOnDescription: true,
      ignoreFocusOut: true,
    });
    if (!picked) return undefined;
    return picked.model ?? this.typeModel(title, current);
  }

  private async typeModel(title: string, current: string): Promise<string | undefined> {
    const value = await vscode.window.showInputBox({
      title,
      value: current,
      prompt: "The model's id, as the provider names it",
      validateInput: (v) => (v.trim() ? undefined : "Can't be empty"),
      ignoreFocusOut: true,
    });
    return value?.trim() || undefined;
  }

  private async setModel(settings: AiSettings, field: ModelField): Promise<string | undefined> {
    const provider = settings.provider;
    const model = await this.pickModel(settings, field, await this.models(settings));
    if (!model || model === settings[provider][field]) return undefined;
    await this.save({ ...settings, [provider]: { ...settings[provider], [field]: model } });
    return `${field === "strongModel" ? "Strong" : "Fast"} model: ${model}`;
  }

  /** Claude's or Ollama's server address, for a proxy or a remote Ollama. */
  private async setServer(settings: AiSettings): Promise<string | undefined> {
    const provider = settings.provider;
    const current = settings[provider].baseUrl;
    const url = await this.askUrl(
      `${label(provider)} server address`,
      current,
      "Leave the default unless you use a proxy or another server",
    );
    if (!url || url === current) return undefined;
    await this.save({ ...settings, [provider]: { ...settings[provider], baseUrl: url } });
    return `${label(provider)} server address: ${url}`;
  }

  private async save(settings: AiSettings): Promise<void> {
    await (await this.backend.get()).call("ai_settings_set", { settings });
    await this.refresh();
  }

  private async setKey(settings: AiSettings): Promise<string | undefined> {
    const provider = settings.provider;
    if (provider === "ollama") return undefined;
    const server = provider === "openai" ? serverName(settings.openai.baseUrl) : label(provider);
    const hasKey = !!this.view!.keys[provider];
    const key = await vscode.window.showInputBox({
      title: `${server} API key`,
      prompt: needsKey(settings)
        ? "Stored in VS Code's secret storage"
        : hasKey
          ? "Leave empty to keep the current key. Stored in VS Code's secret storage."
          : "Leave empty if your server doesn't need one. Stored in VS Code's secret storage.",
      password: true,
      ignoreFocusOut: true,
    });
    if (!key?.trim()) return undefined;
    await (await this.backend.get()).call("api_key_set", { provider, key: key.trim() });
    await this.backend.keepSecret(provider, key.trim());
    await this.refresh();
    return `${server} API key saved.`;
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
      await this.backend.keepSecret("hidden-values", undefined);
      await this.refresh();
      return "Removed the values to hide.";
    }
    if (picked !== add) return undefined;
    const value = await vscode.window.showInputBox({
      title: "Value to hide",
      prompt:
        "Stored in VS Code's secret storage; replaced wherever it appears before anything is sent",
      password: true,
      ignoreFocusOut: true,
    });
    if (!value?.trim()) return undefined;
    // The backend checks the value, then it's kept with the others.
    await sidecar.call("hidden_value_add", { value });
    const kept: string[] = JSON.parse((await this.backend.secret("hidden-values")) ?? "[]");
    const trimmed = value.trim();
    if (!kept.includes(trimmed)) kept.push(trimmed);
    await this.backend.keepSecret("hidden-values", JSON.stringify(kept));
    await this.refresh();
    return "Value added. It won't be sent to the AI.";
  }

  private async removeKey(provider: ProviderKind): Promise<string | undefined> {
    if (provider === "ollama") return undefined;
    await (await this.backend.get()).call("api_key_set", { provider, key: null });
    await this.backend.keepSecret(provider, undefined);
    await this.refresh();
    return `${label(provider)} API key removed.`;
  }
}
