import type { ProviderKind } from "../types";

export const PROVIDERS: { kind: ProviderKind; label: string; env?: string }[] = [
  { kind: "claude", label: "Claude", env: "ANTHROPIC_API_KEY" },
  { kind: "openai", label: "OpenAI or compatible", env: "OPENAI_API_KEY" },
  { kind: "ollama", label: "Ollama" },
];

export const providerLabel = (kind: ProviderKind) =>
  PROVIDERS.find((p) => p.kind === kind)?.label ?? kind;
