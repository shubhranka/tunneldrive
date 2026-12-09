//! Installs the bundled shell integration scripts and configures each shell to load them.

use portable_pty::CommandBuilder;
use std::path::{Path, PathBuf};
use std::{fs, io};

const ZSHENV: &str = include_str!("../shell-integration/zsh/zshenv.zsh");
const ZSH_INTEGRATION: &str = include_str!("../shell-integration/zsh/integration.zsh");
const BASHRC: &str = include_str!("../shell-integration/bash/bashrc.bash");
const FISH_INTEGRATION: &str = include_str!("../shell-integration/fish/integration.fish");

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ShellKind {
    Zsh,
    Bash,
    Fish,
    Other,
}

impl ShellKind {
    pub fn detect(shell: &str) -> Self {
        match Path::new(shell).file_name().and_then(|n| n.to_str()) {
            Some("zsh") => Self::Zsh,
            Some("bash") => Self::Bash,
            Some("fish") => Self::Fish,
            _ => Self::Other,
        }
    }
}

/// Writes the scripts under `dir`, replacing any from an older version.
pub fn install(dir: &Path) -> io::Result<()> {
    let files: [(&str, &str); 4] = [
        ("zsh/.zshenv", ZSHENV),
        ("zsh/integration.zsh", ZSH_INTEGRATION),
        ("bash/bashrc", BASHRC),
        ("fish/integration.fish", FISH_INTEGRATION),
    ];
    for (rel, contents) in files {
        let path = dir.join(rel);
        fs::create_dir_all(path.parent().expect("script paths have a parent"))?;
        fs::write(path, contents)?;
    }
    Ok(())
}

pub fn user_shell() -> PathBuf {
    std::env::var_os("SHELL")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if cfg!(target_os = "macos") {
                "/bin/zsh".into()
            } else {
                "/bin/bash".into()
            }
        })
}

/// Builds the command that starts `shell` with integration loaded from `dir`,
/// in `cwd` when it is a directory, otherwise in the home directory.
pub fn command(shell: &Path, kind: ShellKind, dir: &Path, cwd: Option<&Path>) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(shell);
    match kind {
        ShellKind::Zsh => {
            cmd.arg("-l");
            if let Some(user_zdotdir) = std::env::var_os("ZDOTDIR") {
                cmd.env("TD_USER_ZDOTDIR", user_zdotdir);
            }
            cmd.env("ZDOTDIR", dir.join("zsh"));
        }
        ShellKind::Bash => {
            cmd.arg("--rcfile");
            cmd.arg(dir.join("bash/bashrc"));
            cmd.arg("-i");
        }
        ShellKind::Fish => {
            let script = dir.join("fish/integration.fish");
            cmd.arg("-l");
            cmd.arg("--init-command");
            cmd.arg(format!("source {}", fish_quote(&script.to_string_lossy())));
        }
        ShellKind::Other => {
            cmd.arg("-l");
        }
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "TunnelDrive");
    // Apps launched from Finder get no locale, which breaks multibyte input in zsh.
    if std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
    match cwd.filter(|c| c.is_dir()) {
        Some(cwd) => cmd.cwd(cwd),
        None => {
            if let Some(home) = std::env::home_dir() {
                cmd.cwd(home);
            }
        }
    }
    cmd
}

fn fish_quote(s: &str) -> String {
    format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_shell_kind() {
        assert_eq!(ShellKind::detect("/bin/zsh"), ShellKind::Zsh);
        assert_eq!(ShellKind::detect("/opt/homebrew/bin/fish"), ShellKind::Fish);
        assert_eq!(ShellKind::detect("bash"), ShellKind::Bash);
        assert_eq!(ShellKind::detect("/bin/sh"), ShellKind::Other);
    }

    #[test]
    fn quotes_fish_paths() {
        assert_eq!(fish_quote("/a b/it's"), r"'/a b/it\'s'");
    }

    /// Runs real shells through the integration scripts with an empty HOME and
    /// checks the block protocol end to end.
    mod live {
        use super::*;
        use crate::parser::{ParsedEvent, Parser};
        use portable_pty::{PtySize, native_pty_system};
        use std::sync::mpsc;
        use std::time::Duration;

        fn run_shell(shell: &str, input: &str, commands: usize) -> Vec<ParsedEvent> {
            let tmp =
                std::env::temp_dir().join(format!("td-shell-test-{}-{shell}", std::process::id()));
            let (dir, home) = (tmp.join("integration"), tmp.join("home"));
            install(&dir).unwrap();
            fs::create_dir_all(&home).unwrap();

            let path = PathBuf::from("/bin").join(shell);
            let mut cmd = command(&path, ShellKind::detect(shell), &dir, None);
            cmd.env("HOME", &home);
            cmd.env_remove("TD_USER_ZDOTDIR");
            let pair = native_pty_system()
                .openpty(PtySize {
                    rows: 24,
                    cols: 80,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .unwrap();
            let mut child = pair.slave.spawn_command(cmd).unwrap();
            drop(pair.slave);
            let mut reader = pair.master.try_clone_reader().unwrap();
            let mut writer = pair.master.take_writer().unwrap();

            let (tx, rx) = mpsc::channel();
            std::thread::spawn(move || {
                let mut parser = Parser::new();
                let mut buf = [0u8; 4096];
                while let Ok(n) = io::Read::read(&mut reader, &mut buf) {
                    if n == 0 || tx.send(parser.feed(&buf[..n])).is_err() {
                        break;
                    }
                }
            });

            let next = || {
                rx.recv_timeout(Duration::from_secs(10))
                    .expect("shell timed out")
            };
            // zsh discards typeahead during startup, so wait for the first prompt like the UI does.
            while !next().contains(&ParsedEvent::Prompt) {}
            writer.write_all(input.as_bytes()).unwrap();

            let mut events = Vec::new();
            let mut ends = 0;
            while ends < commands || events.last() != Some(&ParsedEvent::Prompt) {
                let batch = next();
                ends += batch
                    .iter()
                    .filter(|e| matches!(e, ParsedEvent::CommandEnd { .. }))
                    .count();
                events.extend(batch);
            }
            child.kill().ok();
            fs::remove_dir_all(&tmp).ok();
            events
        }

        fn summarize(
            events: &[ParsedEvent],
        ) -> (Vec<Option<String>>, Vec<i32>, String, Option<String>) {
            let mut commands = Vec::new();
            let mut exits = Vec::new();
            let mut output = String::new();
            let mut cwd = None;
            for e in events {
                match e {
                    ParsedEvent::CommandStart { command } => commands.push(command.clone()),
                    ParsedEvent::CommandEnd { exit_code } => exits.push(*exit_code),
                    ParsedEvent::Output(s) => output.push_str(s),
                    ParsedEvent::Cwd(c) => cwd = Some(c.clone()),
                    _ => {}
                }
            }
            (commands, exits, output, cwd)
        }

        use std::io::Write;

        #[test]
        #[ignore = "spawns real shells; run with --ignored"]
        fn zsh_blocks() {
            let events = run_shell("zsh", "echo héllo\rfalse\rcd /tmp\r", 3);
            let (commands, exits, output, cwd) = summarize(&events);
            let expected = ["echo héllo", "false", "cd /tmp"].map(|c| Some(c.to_string()));
            assert_eq!(commands, expected);
            assert_eq!(exits, [0, 1, 0]);
            assert_eq!(output, "héllo\r\n");
            assert_eq!(cwd.as_deref(), Some("/tmp"));
        }

        #[test]
        #[ignore = "spawns real shells; run with --ignored"]
        fn bash_blocks() {
            let events = run_shell("bash", "echo héllo; true\rfalse\rcd /tmp\r", 3);
            let (commands, exits, output, cwd) = summarize(&events);
            assert_eq!(commands, [None, None, None]);
            assert_eq!(exits, [0, 1, 0]);
            assert_eq!(output, "héllo\r\n");
            assert_eq!(cwd.as_deref(), Some("/tmp"));
        }
    }
}
