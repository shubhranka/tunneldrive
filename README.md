<p align="center">
  <img src=".github/assets/banner.png" alt="tunneldrive: the AI terminal" width="100%" />
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-F2A33A?style=flat-square&labelColor=0B0D0C" /></a>
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-F2A33A?style=flat-square&labelColor=0B0D0C" />
  <img alt="React and TypeScript" src="https://img.shields.io/badge/React-TypeScript-F2A33A?style=flat-square&labelColor=0B0D0C" />
  <img alt="Rust" src="https://img.shields.io/badge/Rust-backend-F2A33A?style=flat-square&labelColor=0B0D0C" />
  <img alt="Status: pre-release" src="https://img.shields.io/badge/status-pre--release-8F8C84?style=flat-square&labelColor=0B0D0C" />
</p>

TunnelDrive is a desktop terminal that runs your real shell and splits each command into its own block. When a command fails, it suggests a fix as a diff you can apply with one click. You can ask questions in plain English, or hand a task to an agent that runs it step by step. The agent asks for approval before it runs a command or edits a file.

It works with Claude, OpenAI or a local Ollama model. Your API keys stay in the OS keychain.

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

**Command palette.** ⌘K searches workflows, tabs, actions and your command history. If nothing matches, it offers to ask the AI or start an agent task with what you typed.

<p align="center">
  <img src=".github/assets/palette.png" alt="The command palette listing workflows, tabs and actions" width="100%" />
</p>

**And also**

- **Autosuggest:** ghost text from your history appears instantly, with an AI completion if you pause. Tab accepts it.
- **Workflows:** saved command sequences with `{{placeholders}}`. Select blocks and save them as a workflow, then run it from the sidebar or the palette.
- **Tabs:** each tab has its own shell. Double-click a tab to rename it, drag tabs to reorder them, and your tabs come back after a restart.
- **Shell integration:** zsh, bash and fish load your own rc files as usual.

## AI providers

| Provider | Fast model (completions) | Strong model (fixes, answers, agent) | Key                |
| -------- | ------------------------ | ------------------------------------ | ------------------ |
| Claude   | `claude-haiku-5-5`       | `claude-opus-5-5`                    | OS keychain        |
| OpenAI   | `gpt-5-mini`             | `gpt-5`                              | OS keychain        |
| Ollama   | `llama3.2`               | `llama3.2`                           | None, runs locally |

You can change the models and base URLs in **AI settings**: click _AI model_ in the sidebar or find it in the palette.

## Getting started

There are no prebuilt releases yet, so build it from source. You need [Node.js](https://nodejs.org) 22 or later, [Rust](https://rustup.rs) (stable), and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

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
   ├─ ai            Claude, OpenAI and Ollama behind one streaming trait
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

[MIT](LICENSE). The bundled Inter and JetBrains Mono fonts are under the SIL Open Font License; see [src/assets/fonts/LICENSES.txt](src/assets/fonts/LICENSES.txt).
