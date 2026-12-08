// Mock data reproducing the scenario in the design mockup. Replaced by real
// PTY sessions in Phase 1 and SQLite-backed lists in Phases 2 and 5.
import type { Block, ContextChips, SidebarItem, Tab } from "../types";

const apiBlocks: Block[] = [
  {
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
    fix: {
      explanation:
        "TOKEN_TTL is read from the environment as a string, so the strict equality check fails. Parse it once when config loads.",
      diff: [
        { kind: "del", text: "const ttl = process.env.TOKEN_TTL ?? 900;" },
        { kind: "add", text: "const ttl = Number(process.env.TOKEN_TTL ?? 900);" },
      ],
    },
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

export const mockWorkflows: SidebarItem[] = [
  { id: "w1", label: "Rotate staging keys" },
  { id: "w2", label: "Tail prod logs" },
  { id: "w3", label: "Reset local database" },
];

export const mockRecentAsks: SidebarItem[] = [
  { id: "r1", label: "Why is port 3000 busy?" },
  { id: "r2", label: "Squash last 3 commits" },
];

export const mockInput = "git commit -am ";
export const mockSuggestion = '"fix(auth): parse TOKEN_TTL as number"';
