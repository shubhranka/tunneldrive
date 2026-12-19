// Mock data reproducing the scenario in the design mockup. Replaced by real
// PTY sessions in Phase 1 and SQLite-backed lists in Phases 2 and 5.
import type { SettingsView } from "../lib/ipc";
import type { Block, ContextChips, SidebarItem, SuggestedFix, Tab, Workflow } from "../types";

export const mockFix: SuggestedFix = {
  explanation:
    "TOKEN_TTL is read from the environment as a string, so the strict equality check fails. Parse it once when config loads.",
  edits: [
    {
      path: "src/auth/token.ts",
      old: "const ttl = process.env.TOKEN_TTL ?? 900;",
      new: "const ttl = Number(process.env.TOKEN_TTL ?? 900);",
    },
  ],
  command: "npm test -- auth",
  note: null,
};

const apiBlocks: Block[] = [
  {
    kind: "command",
    id: "b1",
    cwd: "~/acme/api",
    gitBranch: "main",
    command: "git pull --rebase",
    output: [
      "Updating 4f2a1c9..b81e7d0",
      "Fast-forward",
      " src/auth/token.ts        | 12 ++++++------",
      " src/auth/token.test.ts   | 28 ++++++++++++++++++",
      " 2 files changed, 34 insertions(+), 6 deletions(-)",
    ].join("\n"),
    exitCode: 0,
    durationMs: 210,
  },
  {
    kind: "command",
    id: "b2",
    cwd: "~/acme/api",
    gitBranch: "main",
    command: "npm test -- auth",
    output: [
      "\x1b[31mFAIL\x1b[0m  src/auth/token.test.ts",
      "  token › expires after TTL",
      "    Expected: 900",
      '    Received: "900"',
      "Tests: 1 failed, 11 passed, 12 total",
    ].join("\n"),
    exitCode: 1,
    durationMs: 4800,
    fix: { status: "ready", fix: mockFix },
  },
];

export const mockContext: ContextChips = {
  cwd: "~/acme/api",
  git: { branch: "main", dirty: 2 },
  runtime: "node 22.11",
};

const mockTab = (id: string, title: string, blocks: Block[]): Tab => ({
  id,
  title,
  blocks,
  status: "ready",
  context: mockContext,
  altScreen: false,
});

export const mockTabs: Tab[] = [
  mockTab("t1", "api-server", apiBlocks),
  mockTab("t2", "deploy-prod", []),
  mockTab("t3", "scratch", []),
];

export const mockWorkflows: Workflow[] = [
  { id: "w1", name: "Rotate staging keys", commands: ["./scripts/rotate-keys.sh staging"] },
  {
    id: "w2",
    name: "Tail prod logs",
    commands: ["kubectl config use-context prod", "kubectl logs -f deploy/{{service}} --since=10m"],
  },
  {
    id: "w3",
    name: "Reset local database",
    commands: ["dropdb --if-exists acme_dev", "createdb acme_dev", "npm run db:migrate"],
  },
];

export const mockRecentAsks: SidebarItem[] = [
  { id: "r1", label: "Why is port 3000 busy?" },
  { id: "r2", label: "Squash last 3 commits" },
];

export const mockInput = "git commit -am ";
export const mockSuggestion = '"fix(auth): parse TOKEN_TTL as number"';

export const mockSettings: SettingsView = {
  settings: {
    provider: "claude",
    autoFix: true,
    autosuggest: true,
    manualOnly: false,
    maskSecrets: true,
    hidePatterns: [],
    hideCommands: [],
    claude: {
      baseUrl: "https://api.anthropic.com",
      fastModel: "claude-haiku-5-5",
      strongModel: "claude-opus-5-5",
    },
    openai: { baseUrl: "https://api.openai.com/v1", fastModel: "gpt-5-mini", strongModel: "gpt-5" },
    ollama: { baseUrl: "http://localhost:11434", fastModel: "llama3.2", strongModel: "llama3.2" },
  },
  keys: { claude: null, openai: null },
  hiddenValues: 0,
};

/** Streamed in the browser preview, where there is no backend to ask. */
export const mockAnswer = [
  "Another process is already listening on port 3000. Find out which one:",
  "",
  "```sh",
  "lsof -i :3000",
  "```",
  "",
  "Then stop it using the **PID** from the second column:",
  "",
  "```sh",
  "kill <pid>",
  "```",
].join("\n");
