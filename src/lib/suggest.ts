// Ghost-text suggestions from command history.

/** The rest of the newest history entry that starts with `input`; empty when none does. */
export function historySuggestion(input: string, history: readonly string[]): string {
  if (!input.trim()) return "";
  for (let i = history.length - 1; i >= 0; i--) {
    const command = history[i];
    if (command.length > input.length && command.startsWith(input)) {
      return command.slice(input.length);
    }
  }
  return "";
}
