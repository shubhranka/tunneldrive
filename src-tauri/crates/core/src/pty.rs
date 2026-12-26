//! One PTY-backed shell per tab, streaming parsed block events to the frontend.

use crate::Sink;
use crate::context::{self, ShellContext, display_path};
use crate::parser::{ParsedEvent, Parser};
use crate::shell_integration::{self, ShellKind};
use portable_pty::{ChildKiller, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use std::collections::HashMap;
use std::fmt::Display;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Serialize)]
pub struct Cwd {
    pub path: String,
    pub display: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PtyEvent {
    Output {
        data: String,
    },
    CommandStart {
        command: Option<String>,
        cwd: Option<Cwd>,
    },
    CommandEnd {
        exit_code: i32,
    },
    Prompt {
        cwd: Option<Cwd>,
    },
    AltScreen {
        active: bool,
    },
    Exit {
        code: Option<u32>,
    },
}

struct Session {
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    shell_pid: Option<u32>,
    /// The shell's PATH, reported at each prompt; used to run context tools.
    shell_path: Mutex<Option<String>>,
}

pub struct PtyManager {
    integration_dir: PathBuf,
    sessions: Arc<Mutex<HashMap<String, Arc<Session>>>>,
}

impl PtyManager {
    pub fn new(integration_dir: PathBuf) -> Self {
        Self {
            integration_dir,
            sessions: Arc::default(),
        }
    }

    /// The PATH a session's shell last reported.
    pub fn shell_path(&self, id: &str) -> Option<String> {
        self.get(id).ok()?.shell_path.lock().unwrap().clone()
    }

    fn get(&self, id: &str) -> Result<Arc<Session>, String> {
        self.sessions
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| format!("no session {id}"))
    }

    /// Ends every shell, for when the UI goes away.
    pub fn kill_all(&self) {
        for session in self.sessions.lock().unwrap().values() {
            let _ = session.killer.lock().unwrap().kill();
        }
    }
}

fn err(e: impl Display) -> String {
    e.to_string()
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.max(2),
        rows: rows.max(2),
        pixel_width: 0,
        pixel_height: 0,
    }
}

pub fn pty_spawn(
    state: &PtyManager,
    session_id: String,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    on_event: impl Sink<Vec<PtyEvent>>,
) -> Result<ShellKind, String> {
    if state.sessions.lock().unwrap().contains_key(&session_id) {
        return Err(format!("session {session_id} already exists"));
    }
    let shell = shell_integration::user_shell();
    let kind = ShellKind::detect(&shell.to_string_lossy());
    let cmd = shell_integration::command(
        &shell,
        kind,
        &state.integration_dir,
        cwd.as_deref().map(Path::new),
    );

    let pair = native_pty_system().openpty(size(cols, rows)).map_err(err)?;
    let mut child = pair.slave.spawn_command(cmd).map_err(err)?;
    // The reader only sees EOF once every handle to the slave side is closed.
    drop(pair.slave);

    let reader = pair.master.try_clone_reader().map_err(err)?;
    let session = Arc::new(Session {
        writer: Mutex::new(pair.master.take_writer().map_err(err)?),
        killer: Mutex::new(child.clone_killer()),
        shell_pid: child.process_id(),
        master: Mutex::new(pair.master),
        shell_path: Mutex::default(),
    });
    state
        .sessions
        .lock()
        .unwrap()
        .insert(session_id.clone(), session.clone());

    let sessions = state.sessions.clone();
    std::thread::spawn(move || {
        let frontend_alive = read_loop(reader, &session, &on_event);
        if !frontend_alive {
            let _ = child.kill();
        }
        let code = child.wait().ok().map(|s| s.exit_code());
        // Remove first so the frontend can respawn under the same id as soon as it hears.
        sessions.lock().unwrap().remove(&session_id);
        on_event.send(vec![PtyEvent::Exit { code }]);
    });

    Ok(kind)
}

/// Pumps PTY output to the frontend until the shell exits. Returns false if the
/// frontend stopped listening first.
fn read_loop(
    mut reader: Box<dyn Read + Send>,
    session: &Session,
    sink: &impl Sink<Vec<PtyEvent>>,
) -> bool {
    let home = std::env::home_dir();
    let mut parser = Parser::new();
    let mut cwd: Option<Cwd> = None;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = match reader.read(&mut buf) {
            Ok(0) | Err(_) => return true,
            Ok(n) => n,
        };
        let mut batch = Vec::new();
        for event in parser.feed(&buf[..n]) {
            match event {
                ParsedEvent::Output(data) => batch.push(PtyEvent::Output { data }),
                ParsedEvent::CommandStart { command } => batch.push(PtyEvent::CommandStart {
                    command,
                    cwd: cwd.clone(),
                }),
                ParsedEvent::CommandEnd { exit_code } => {
                    batch.push(PtyEvent::CommandEnd { exit_code })
                }
                ParsedEvent::Prompt => batch.push(PtyEvent::Prompt { cwd: cwd.clone() }),
                ParsedEvent::AltScreen(active) => batch.push(PtyEvent::AltScreen { active }),
                ParsedEvent::Cwd(path) => {
                    cwd = Some(Cwd {
                        display: display_path(&path, home.as_deref()),
                        path,
                    })
                }
                ParsedEvent::ShellPath(path) => *session.shell_path.lock().unwrap() = Some(path),
            }
        }
        if !batch.is_empty() && !sink.send(batch) {
            return false;
        }
    }
}

pub fn pty_write(state: &PtyManager, session_id: String, data: String) -> Result<(), String> {
    let session = state.get(&session_id)?;
    let mut writer = session.writer.lock().unwrap();
    writer.write_all(data.as_bytes()).map_err(err)?;
    writer.flush().map_err(err)
}

pub fn pty_resize(
    state: &PtyManager,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let session = state.get(&session_id)?;
    let master = session.master.lock().unwrap();
    master.resize(size(cols, rows)).map_err(err)
}

pub fn pty_kill(state: &PtyManager, session_id: String) -> Result<(), String> {
    let session = state.get(&session_id)?;
    let mut killer = session.killer.lock().unwrap();
    killer.kill().map_err(err)
}

/// How long a program gets to exit after SIGTERM before it is killed.
#[cfg(unix)]
const TERMINATE_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

#[cfg(unix)]
impl Session {
    /// The process group of the running command; None while the shell itself has
    /// the terminal (at its prompt, or running a builtin).
    fn foreground(&self) -> Option<libc::pid_t> {
        let group = self.master.lock().unwrap().process_group_leader()?;
        (group > 0 && Some(group as u32) != self.shell_pid).then_some(group)
    }

    /// Whether the running program reads keys itself, rather than whole lines.
    fn reads_keys(&self) -> bool {
        let Some(fd) = self.master.lock().unwrap().as_raw_fd() else {
            return false;
        };
        let mut modes = std::mem::MaybeUninit::<libc::termios>::uninit();
        // SAFETY: `fd` belongs to `self.master`, and `modes` is only read once filled in.
        unsafe {
            libc::tcgetattr(fd, modes.as_mut_ptr()) == 0
                && modes.assume_init().c_lflag & libc::ICANON == 0
        }
    }
}

/// Sends Ctrl-D to a shell in a container, an ssh session or a REPL, which take
/// Ctrl-C as "clear the line". Does nothing for other programs: one that is still
/// shutting down would leave the Ctrl-D for the user's own shell, and close it.
pub fn pty_end_input(state: &PtyManager, session_id: String) -> Result<(), String> {
    #[cfg(unix)]
    {
        let session = state.get(&session_id)?;
        if session.foreground().is_none() || !session.reads_keys() {
            return Ok(());
        }
    }
    pty_write(state, session_id, "\x04".into())
}

/// Ends the running command, but not the shell: SIGTERM, then SIGKILL if it's
/// still there after a moment.
#[cfg(unix)]
pub fn pty_terminate(state: &PtyManager, session_id: String) -> Result<(), String> {
    let session = state.get(&session_id)?;
    let Some(group) = session.foreground() else {
        return Ok(());
    };
    // SAFETY: plain system calls. The group is signalled only while it has the terminal.
    if unsafe { libc::killpg(group, libc::SIGTERM) } != 0 {
        return Err(err(std::io::Error::last_os_error()));
    }
    std::thread::spawn(move || {
        std::thread::sleep(TERMINATE_GRACE);
        if session.foreground() == Some(group) {
            unsafe { libc::killpg(group, libc::SIGKILL) };
        }
    });
    Ok(())
}

#[cfg(not(unix))]
pub fn pty_terminate(_: &PtyManager, _: String) -> Result<(), String> {
    Err("not supported on this system".into())
}

pub async fn shell_context(
    state: &PtyManager,
    session_id: String,
    cwd: String,
) -> Result<ShellContext, String> {
    let path_env = state.get(&session_id)?.shell_path.lock().unwrap().clone();
    tokio::task::spawn_blocking(move || context::gather(&cwd, path_env.as_deref()))
        .await
        .map_err(err)
}

#[cfg(all(test, unix))]
mod live_tests {
    use super::*;
    use std::sync::mpsc::{Receiver, channel};
    use std::time::Duration;

    /// Starts the user's shell and runs `command` until it prints "ready".
    fn start(name: &str, command: &str) -> (PtyManager, String, Receiver<Vec<PtyEvent>>) {
        let dir = std::env::temp_dir().join(format!("td-pty-test-{}-{name}", std::process::id()));
        shell_integration::install(&dir).unwrap();
        let manager = PtyManager::new(dir);
        let (tx, rx) = channel();
        let id = name.to_string();
        pty_spawn(&manager, id.clone(), 80, 24, None, move |e| {
            tx.send(e).is_ok()
        })
        .unwrap();
        wait(&rx, |e| matches!(e, PtyEvent::Prompt { .. }));
        pty_write(&manager, id.clone(), format!("{command}\r")).unwrap();
        wait(
            &rx,
            |e| matches!(e, PtyEvent::Output { data } if data.contains("ready")),
        );
        (manager, id, rx)
    }

    fn wait(rx: &Receiver<Vec<PtyEvent>>, want: impl Fn(&PtyEvent) -> bool) {
        loop {
            let batch = rx.recv_timeout(Duration::from_secs(10)).expect("timed out");
            if batch.iter().any(&want) {
                return;
            }
        }
    }

    fn ends(rx: &Receiver<Vec<PtyEvent>>) -> bool {
        while let Ok(batch) = rx.recv_timeout(Duration::from_secs(1)) {
            if batch
                .iter()
                .any(|e| matches!(e, PtyEvent::CommandEnd { .. }))
            {
                return true;
            }
        }
        false
    }

    fn finish(manager: PtyManager) {
        manager.kill_all();
        std::fs::remove_dir_all(&manager.integration_dir).ok();
    }

    #[test]
    #[ignore = "spawns real shells; run with --ignored"]
    fn end_input_leaves_a_nested_shell() {
        let (m, id, rx) = start("nested", "PS1='ready> ' bash --norc --noprofile -i");
        pty_write(&m, id.clone(), "\x03".into()).unwrap();
        assert!(!ends(&rx), "Ctrl-C alone should not end it");
        pty_end_input(&m, id.clone()).unwrap();
        assert!(ends(&rx));
        // The user's own shell is still there, and a late call leaves it alone.
        std::thread::sleep(Duration::from_millis(200));
        pty_end_input(&m, id.clone()).unwrap();
        pty_terminate(&m, id.clone()).unwrap();
        pty_write(&m, id, "echo alive\r".into()).unwrap();
        wait(
            &rx,
            |e| matches!(e, PtyEvent::Output { data } if data.contains("alive")),
        );
        finish(m);
    }

    #[test]
    #[ignore = "spawns real shells; run with --ignored"]
    fn terminate_ends_a_program_that_ignores_signals() {
        let (m, id, rx) = start(
            "stubborn",
            "sh -c 'trap \"\" INT TERM; echo ready; while :; do sleep 1; done'",
        );
        pty_write(&m, id.clone(), "\x03".into()).unwrap();
        pty_end_input(&m, id.clone()).unwrap();
        assert!(!ends(&rx));
        pty_terminate(&m, id.clone()).unwrap();
        wait(&rx, |e| matches!(e, PtyEvent::CommandEnd { .. }));
        pty_write(&m, id, "echo alive\r".into()).unwrap();
        wait(
            &rx,
            |e| matches!(e, PtyEvent::Output { data } if data.contains("alive")),
        );
        finish(m);
    }
}
