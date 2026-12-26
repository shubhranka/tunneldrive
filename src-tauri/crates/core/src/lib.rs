//! TunnelDrive's backend, independent of how the UI reaches it: the desktop app
//! wraps these commands for Tauri, the sidecar serves them over stdio to VS Code.

pub mod agent;
pub mod ai;
pub mod complete;
pub mod context;
pub mod fix;
mod parser;
pub mod pty;
pub mod redact;
pub mod secrets;
pub mod shell_integration;
pub mod store;
pub mod suggest;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::runtime::Handle;

/// Where a long-running command sends its events: a Tauri channel in the app,
/// a line on stdout in the sidecar. Returns false once nobody is listening.
pub trait Sink<T>: Send + Sync + 'static {
    fn send(&self, event: T) -> bool;
}

impl<T, F: Fn(T) -> bool + Send + Sync + 'static> Sink<T> for F {
    fn send(&self, event: T) -> bool {
        self(event)
    }
}

/// Everything the commands share.
pub struct Core {
    pub pty: pty::PtyManager,
    pub store: Arc<store::Store>,
    pub ai: ai::commands::AiManager,
    backups: PathBuf,
    rt: Handle,
}

impl Core {
    /// `cache_dir` holds the shell integration scripts, `data_dir` the database
    /// and fix backups. Background work runs on `rt`.
    pub fn open(
        cache_dir: &Path,
        data_dir: &Path,
        rt: Handle,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let integration = cache_dir.join("shell-integration");
        shell_integration::install(&integration)?;
        std::fs::create_dir_all(data_dir)?;
        Ok(Self {
            pty: pty::PtyManager::new(integration),
            store: Arc::new(store::Store::open(&data_dir.join("tunneldrive.db"))?),
            ai: ai::commands::AiManager::new(),
            backups: data_dir.join("backups"),
            rt,
        })
    }
}
