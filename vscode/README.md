# TunnelDrive for VS Code

An AI terminal in VS Code's terminal panel. Pick **TunnelDrive** from the new-terminal dropdown (the **˅** next to **+**), or run **TunnelDrive: New Terminal**.

Install it from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=shubhranka.tunneldrive) or [Open VSX](https://open-vsx.org/extension/shubhranka/tunneldrive) (for VSCodium, Cursor, Windsurf and others), or search for "TunnelDrive" in the Extensions view.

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
- **Does tasks for you.** Type `??` and a task, such as `?? make the failing test pass`. The AI works one step at a time: each step shows its reasoning and the command or file edits it wants to make, and waits for you. Enter runs or applies it, `s` skips it, Esc stops the task. Press `a` to let it run safe steps without asking; commands that look destructive (`rm -rf`, `sudo`, force pushes and the like) always ask. Edited files are backed up, and **TunnelDrive: Undo Last Fix** restores the latest ones. A `??` on its own fixes whatever went wrong with the last command.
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

## Secrets

Before anything goes to the AI, secrets become placeholders like `__SECRET_1__`. This covers your commands, their output, and files read for a fix. Replies get the real values back, so what you see and run uses your real values. The answer, agent or fix header says how many were hidden.

TunnelDrive recognises:

- API keys and tokens in common formats;
- private key blocks;
- passwords in URLs and `Authorization` headers;
- values next to a secret-sounding name, such as `API_KEY=…` or `--password …`;
- passwords that common commands take on the command line: `mysql -p…`, `curl -u user:…`, `docker login -p …`, `sshpass -p`, `redis-cli -a`, `ldapsearch -w`, `sqlcmd -P`, `zip -P`, `openssl … pass:…`, `ssh-keygen -N`, `htpasswd -b`, `kubectl … --from-literal`, `vault login`, `aws configure set`, `gh secret set --body`, and `echo … |` into `--password-stdin`, `sudo -S` or `chpasswd`.

For anything else, use **TunnelDrive: AI Settings**:

- **Commands with secrets** takes your own tools' commands, written as you'd type them with `{secret}` where the secret goes, such as `mytool login -k {secret}`, `acme --pin={secret}` or `MYAPP_PIN={secret}`. Use `*` for anything else, as in `backup-cli -u *:{secret}`.
- **Patterns to hide** takes regular expressions.
- **Values to hide** takes exact secrets, which are kept in the system keychain.
  Detection works by pattern, so a secret with no label and no familiar format can still get through unless you add it.

## Requirements

- macOS (Apple Silicon or Intel), or Linux (x64 or Arm) as new as Ubuntu 22.04 or Debian 12, with zsh, bash or fish. Windows isn't supported yet.
- VS Code 1.95 or later.

## License

Copyright © 2026 Shubhranka. All rights reserved. You may install and use TunnelDrive, but you may not copy, modify or redistribute it without written permission. See [LICENSE](LICENSE).
