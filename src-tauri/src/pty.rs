//! One PTY-backed shell per tab, streaming parsed block events to the frontend.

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
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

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
    /// The shell's PATH, reported at each prompt; used to run context tools.
    shell_path: Mutex<Option<String>>,
}

pub struct PtyManager {
    integration_dir: PathBuf,
    sessions: Mutex<HashMap<String, Arc<Session>>>,
}

impl PtyManager {
    pub fn new(integration_dir: PathBuf) -> Self {
        Self {
            integration_dir,
            sessions: Mutex::default(),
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

#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    state: State<PtyManager>,
    session_id: String,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    on_event: Channel<Vec<PtyEvent>>,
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
        master: Mutex::new(pair.master),
        shell_path: Mutex::default(),
    });
    state
        .sessions
        .lock()
        .unwrap()
        .insert(session_id.clone(), session.clone());

    std::thread::spawn(move || {
        let frontend_alive = read_loop(reader, &session, &on_event);
        if !frontend_alive {
            let _ = child.kill();
        }
        let code = child.wait().ok().map(|s| s.exit_code());
        // Remove first so the frontend can respawn under the same id as soon as it hears.
        app.state::<PtyManager>()
            .sessions
            .lock()
            .unwrap()
            .remove(&session_id);
        let _ = on_event.send(vec![PtyEvent::Exit { code }]);
    });

    Ok(kind)
}

/// Pumps PTY output to the frontend until the shell exits. Returns false if the
/// frontend stopped listening first.
fn read_loop(
    mut reader: Box<dyn Read + Send>,
    session: &Session,
    channel: &Channel<Vec<PtyEvent>>,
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
        if !batch.is_empty() && channel.send(batch).is_err() {
            return false;
        }
    }
}

#[tauri::command]
pub fn pty_write(state: State<PtyManager>, session_id: String, data: String) -> Result<(), String> {
    let session = state.get(&session_id)?;
    let mut writer = session.writer.lock().unwrap();
    writer.write_all(data.as_bytes()).map_err(err)?;
    writer.flush().map_err(err)
}

#[tauri::command]
pub fn pty_resize(
    state: State<PtyManager>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let session = state.get(&session_id)?;
    let master = session.master.lock().unwrap();
    master.resize(size(cols, rows)).map_err(err)
}

#[tauri::command]
pub fn pty_kill(state: State<PtyManager>, session_id: String) -> Result<(), String> {
    let session = state.get(&session_id)?;
    let mut killer = session.killer.lock().unwrap();
    killer.kill().map_err(err)
}

#[tauri::command]
pub async fn shell_context(
    state: State<'_, PtyManager>,
    session_id: String,
    cwd: String,
) -> Result<ShellContext, String> {
    let path_env = state.get(&session_id)?.shell_path.lock().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || context::gather(&cwd, path_env.as_deref()))
        .await
        .map_err(err)
}
