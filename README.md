<p align="center">
  <img src=".github/assets/banner.png" alt="tunneldrive: the AI terminal" width="100%" />
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: proprietary" src="https://img.shields.io/badge/license-proprietary-F2A33A?style=flat-square&labelColor=0B0D0C" /></a>
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-F2A33A?style=flat-square&labelColor=0B0D0C" />
  <img alt="React and TypeScript" src="https://img.shields.io/badge/React-TypeScript-F2A33A?style=flat-square&labelColor=0B0D0C" />
  <img alt="Rust" src="https://img.shields.io/badge/Rust-backend-F2A33A?style=flat-square&labelColor=0B0D0C" />
  <img alt="Status: pre-release" src="https://img.shields.io/badge/status-pre--release-8F8C84?style=flat-square&labelColor=0B0D0C" />
</p>

TunnelDrive is a desktop terminal that runs your real shell and splits each command into its own block. When a command fails, it suggests a fix as a diff you can apply with one click. You can ask questions in plain English, or hand a task to an agent that runs it step by step. The agent asks for approval before it runs a command or edits a file.

It works with Claude, OpenAI or any OpenAI-compatible server, or a local Ollama model. Secrets in your commands, their output and your files are replaced with placeholders before anything reaches the AI, and your API keys stay in the OS keychain. TunnelDrive also runs inside VS Code as a terminal.

<p align="center">
  <img src=".github/assets/fix.png" alt="A failed test run with a suggested fix shown as a diff, ready to apply and rerun" width="100%" />
</p>

## Features

**Blocks, not scrollback.** Each command gets its own block showing the directory, git branch, duration and exit code. Failed commands are marked so you can spot them. Full-screen programs like `vim`, `htop` and `less` open in a real terminal view and return to blocks when they exit.

**Fixes when a command fails.** TunnelDrive reads the error and the files it points to, explains what went wrong and shows the change as a diff. _Apply fix and rerun_ writes the edit, keeping a backup you can restore, and runs the command again. The AI can only write to files under the current directory, and only after you click.

**Ask in plain English.** Switch the composer to _Ask AI_ and type a question. Answers stream in with runnable command chips. ⌘I attaches the last command and its output, so you can ask "why did this fail?" without copying anything.

<p align="center">
  <img src=".github/assets/ask.png" alt="An AI answer explaining a busy port, with runnable lsof and kill commands" width="100%" />
</p>

**Agent tasks.** Press ⌘Enter, or click _Do it for me_ on an answer, and the agent works through the task one step at a time. It runs commands and makes reviewed file edits, reads each result, and stops when the task is done. You approve every step. _Auto-run safe steps_ lets harmless commands through without asking, but risky ones like `rm -rf`, `sudo` or a force push always wait for you.

<p align="center">
  <img src=".github/assets/agent.png" alt="An agent task proposing to run the failing test, waiting for Run or Skip" width="100%" />
</p>

**Secrets never reach the AI.** Before a request leaves your machine, TunnelDrive swaps every secret it finds for a placeholder, and puts the real value back in the reply. The AI never sees your keys or passwords, while the answers, fixes and agent commands you see and run use the real values.

```
you type    curl -u admin:hunter22 https://api.example.com/deploy
AI sees     curl -u admin:__SECRET_1__ https://api.example.com/deploy
AI replies  curl -u admin:__SECRET_1__ -X POST https://api.example.com/deploy
you run     curl -u admin:hunter22 -X POST https://api.example.com/deploy
```

It knows common token formats, private keys, `API_KEY=…`-style values, and the way many common tools take passwords (`mysql -p…`, `docker login -p`, `sshpass -p`, `openssl … pass:…` and more). For your own tools, write the command once with `{secret}` where the secret goes, such as `mytool login -k {secret}`, and it's hidden wherever that command appears. See [Secrets stay on your machine](#secrets-stay-on-your-machine).

**Command palette.** ⌘K searches workflows, tabs, actions and your command history. If nothing matches, it offers to ask the AI or start an agent task with what you typed.

<p align="center">
  <img src=".github/assets/palette.png" alt="The command palette listing workflows, tabs and actions" width="100%" />
</p>

**And also**

- **Autosuggest:** ghost text from your history appears instantly, with an AI completion if you pause. Tab accepts it.
- **Workflows:** saved command sequences with `{{placeholders}}`. Select blocks and save them as a workflow, then run it from the sidebar or the palette.
- **Tabs:** each tab has its own shell. Double-click a tab to rename it, drag tabs to reorder them, and your tabs come back after a restart.
- **Shell integration:** zsh, bash and fish load your own rc files as usual.
- **VS Code:** pick _TunnelDrive_ from the terminal panel's new-terminal dropdown for the same fixes, answers (`? question`), agent tasks (`?? task`), completions and secret hiding, drawn as text in VS Code's own terminal. Install it from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=shubhranka.tunneldrive) or [Open VSX](https://open-vsx.org/extension/shubhranka/tunneldrive) (macOS and Linux), or see [vscode/README.md](vscode/README.md).

## AI providers

| Provider             | Fast model (completions) | Strong model (fixes, answers, agent) | Key                                                   |
| -------------------- | ------------------------ | ------------------------------------ | ----------------------------------------------------- |
| Claude               | `claude-haiku-5-5`       | `claude-opus-5-5`                    | OS keychain                                           |
| OpenAI or compatible | `gpt-5-mini`             | `gpt-5`                              | OS keychain; optional for servers other than OpenAI's |
| Ollama               | `llama3.2`               | `llama3.2`                           | None, runs locally                                    |

**OpenAI or compatible** works with OpenAI and with any server that speaks the OpenAI Chat Completions API, such as OpenRouter, Groq, LM Studio or vLLM: set its base URL, including `/v1`. You can change the models and base URLs in **AI settings**: click _AI model_ in the sidebar or find it in the palette.

## Secrets stay on your machine

Before anything goes to the AI, TunnelDrive replaces secrets with placeholders like `__SECRET_1__`. This covers your questions, commands and their output, files read for a fix (such as a `.env` named in an error), every step of an agent task, and the git diff sent for commit messages. Replies get the real values back, so the answers, fixes and agent steps you see, and the commands they run, use your real values. The same secret always gets the same placeholder, and the table of placeholders lives only in memory: it's never saved or logged. Each answer says how many secrets were hidden, and **Hide secrets from the AI** in AI settings turns it off.

TunnelDrive recognises:

- API keys and tokens in common formats (AWS, GitHub, GitLab, Slack, Stripe, Google, OpenAI, Anthropic, npm, JWTs);
- private key blocks;
- passwords in URLs and `Authorization` headers;
- values next to a secret-sounding name, such as `API_KEY=…`, `"client_secret": "…"`, `X-Api-Key: …` or `--password …`;
- passwords that common commands take on the command line: `mysql -p…`, `curl -u user:…`, `docker login -p …`, `sshpass -p`, `redis-cli -a`, `ldapsearch -w`, `sqlcmd -P`, `zip -P`, `openssl … pass:…`, `ssh-keygen -N`, `htpasswd -b`, `kubectl … --from-literal`, `vault login`, `aws configure set`, `gh secret set --body`, and `echo … |` into `--password-stdin`, `sudo -S` or `chpasswd`.

### Your own commands

Tell TunnelDrive how your own tools take secrets. In **AI settings**, under **Your commands that take a secret** (in VS Code: **TunnelDrive: AI Settings** → **Commands with secrets**), write each command as you'd type it, with `{secret}` where the secret goes:

| You write                  | Hidden in                                                     |
| -------------------------- | ------------------------------------------------------------- |
| `mytool login -k {secret}` | `mytool --debug login -k abc123` → `-k __SECRET_1__`          |
| `deploy -p{secret}`        | `deploy -pxyz987 prod` → `-p__SECRET_1__ prod`                |
| `acme --pin={secret}`      | `acme sync --pin=4321` → `--pin=__SECRET_1__`                 |
| `backup-cli -u *:{secret}` | `backup-cli -u me:hunter2 /` → `-u me:__SECRET_1__ /`         |
| `MYAPP_PIN={secret}`       | `MYAPP_PIN=5555 ./run.sh` → `MYAPP_PIN=__SECRET_1__ ./run.sh` |

- The first word is the command; `./mytool` and `/usr/local/bin/mytool` count too.
- The other words must come in order, but other arguments may sit between them, like `--debug` above.
- `{secret}` and `*` follow the word before them directly, and `*` stands for any text.
- A rule never reaches past a `|`, `;` or `&` into the next command.

You can also add regular expressions, or exact values such as a password, which are kept in the keychain.

Detection works by pattern, so a secret with no label and no familiar format, given to a tool you haven't listed, can still get through.

## Getting started

On macOS, install it with [Homebrew](https://brew.sh):

```sh
brew tap shubhranka/tap
brew trust shubhranka/tap   # Homebrew only loads third-party taps you trust
brew install --cask tunneldrive
```

or download a `.dmg` (macOS) or an `.AppImage`, `.deb` or `.rpm` (Linux) from [Releases](https://github.com/shubhranka/tunneldrive/releases).

The app checks for new versions when it starts and every few hours, downloads them in the background, and offers a restart in the tab bar.

To build it from source, you need [Node.js](https://nodejs.org) 22 or later, [Rust](https://rustup.rs) (stable), and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```sh
git clone https://github.com/shubhranka/tunneldrive.git
cd tunneldrive
npm install
npm run tauri dev      # run the app with hot reload
npm run tauri build    # build a release bundle into src-tauri/target/release/bundle
```

`npm run dev` serves the UI alone at http://localhost:1420 with sample data. That's handy for working on the interface without a shell or an API key.

TunnelDrive is developed and tested on macOS. Linux should work. Windows isn't supported yet because it needs a PowerShell integration script.

## Keyboard shortcuts

| Shortcut    | Action                                 |
| ----------- | -------------------------------------- |
| ⌘K          | Command palette                        |
| ⌘T          | New tab                                |
| ⌘1 – ⌘9     | Switch to a tab (⌘9 is the last tab)   |
| ⌘I          | Ask AI about the last command          |
| Enter       | Run a command, or ask in _Ask AI_ mode |
| ⌘Enter      | Start an agent task                    |
| Shift-Enter | New line                               |
| Tab / Esc   | Accept / dismiss the suggestion        |
| Tab         | Complete a file or folder name         |
| ↑ / ↓       | Command history                        |

On Linux, use Ctrl+Shift instead of ⌘ for the tab and palette shortcuts.

## How it works

```
React UI (Vite, Zustand, cmdk)
   │  Tauri IPC channels
Rust backend
   ├─ pty           one shell per tab (portable-pty)
   ├─ shell scripts zsh / bash / fish hooks that emit OSC 133 marks + cwd
   ├─ parser        turns the byte stream into block start / output / end events
   ├─ ai            Claude, OpenAI-compatible and Ollama behind one streaming trait
   ├─ redact        swaps secrets for placeholders on the way out, and back on the way in
   ├─ fix / agent   structured fixes and agent steps, checked before anything is written
   └─ store         SQLite for history, asks, workflows and tabs; keys in the OS keychain
```

The shell marks where each command starts and ends, so blocks come from the shell itself rather than from guessing at prompts.

## Development

```sh
npm test               # frontend unit tests (Vitest)
npm run lint           # ESLint
npm run typecheck      # tsc
npx prettier --check .
cd src-tauri && cargo test && cargo clippy
```

## License

Copyright © 2026 Shubhranka. All rights reserved. You may install and use the official builds of TunnelDrive, but you may not copy, modify or redistribute its code without written permission; see [LICENSE](LICENSE). Versions released before this change stay under the MIT License.

The bundled Inter and JetBrains Mono fonts are under the SIL Open Font License; see [src/assets/fonts/LICENSES.txt](src/assets/fonts/LICENSES.txt).
