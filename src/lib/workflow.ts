// Workflow commands with `{{name}}` placeholders.

const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g;

/** Placeholder names in the order they first appear. */
export function workflowParams(commands: readonly string[]): string[] {
  const names = new Set<string>();
  for (const command of commands) {
    for (const match of command.matchAll(PLACEHOLDER)) names.add(match[1]);
  }
  return [...names];
}

/** Replaces each placeholder with its value, inserted as typed. */
export function fillWorkflow(
  commands: readonly string[],
  values: Readonly<Record<string, string>>,
): string[] {
  return commands.map((command) =>
    command.replace(PLACEHOLDER, (match, name: string) => values[name] ?? match),
  );
}

/** One command per non-blank line. */
export function parseCommands(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
