# TunnelDrive for VS Code

An AI terminal in VS Code's terminal panel. Pick **TunnelDrive** from the new-terminal dropdown (the **˅** next to **+**), or run **TunnelDrive: New Terminal**.

```
~/app git:(main) ❯ npm run build
src/a.ts:3 error TS2304: Cannot find name 'foo'.
✗ exit 2 · 1.2s
╭─ ✦ Suggested fix
│ foo isn't imported.
│ src/a.ts
│ - bar()
│ + import { foo } from "./foo";
╰─ ⇥ apply fix and rerun · ? explain · esc dismiss
~/app git:(main) ❯ ⇥ apply fix and rerun
```

## What it does

- **Suggests a fix when a command fails.** Press Tab to apply it and rerun the command, or Esc to dismiss it. Changed files are backed up first; **TunnelDrive: Undo Last Fix** restores them.
- **Answers questions.** Type `?` and a question, then Enter. A `?` on its own asks why the last command failed. If the answer suggests a command, Tab on an empty line inserts it, and Enter runs it.
- **Completes commands as you type.** Suggestions come from your history first, then from the AI. Tab or → takes one.
- **Shows a status line** after a command that failed or took a second or more.

While a command runs, your keys go straight to the shell, so interactive programs, vim and less work as usual. At the prompt, TunnelDrive edits the line itself, so your shell's own Tab completion and Ctrl-R aren't available there.

## Setting up the AI

Run **TunnelDrive: AI Settings** to choose a provider and enter an API key:

- **Claude** (the default) or **OpenAI** need an API key. It's stored in your system keychain.
- **OpenAI** also works with any server that speaks the OpenAI Chat Completions API: set **Server address** to its base URL, including `/v1`, and the model names to the ones it lists.
- **Ollama** needs no key.

The same screen sets the models, and turns off completions, automatic fix suggestions, or all AI contact unless you ask.

Nothing is sent to the AI unless one of these features is on or you ask a question. What's sent: the current folder, the git branch, and your last few commands with the end of their output.

## Requirements

- macOS or Linux, with zsh, bash or fish. Windows isn't supported yet.
- VS Code 1.95 or later.
