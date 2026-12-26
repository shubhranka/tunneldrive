//! Serves TunnelDrive's backend over stdio for the VS Code extension.
//!
//! One JSON object per line each way. Commands and their arguments match the
//! app's Tauri commands, with camelCase argument names.
//!
//! - In: `{"id": 1, "cmd": "pty_write", "args": {"sessionId": "a", "data": "ls\n"}}`.
//!   A command that streams events (pty_spawn, ai_*) also takes `"channel": n`,
//!   a number the caller picks. `channel_close` with `{"channels": [n]}` stops
//!   them; a shell whose channel closes is ended, as when a Tauri window goes.
//! - Out: `{"ready": {...}}` once at start, then `{"id": 1, "ok": result}` or
//!   `{"id": 1, "error": "message"}` per request, and `{"channel": n, "event": e}`.
//!
//! Commands that return at once are handled in order, so keystrokes sent with
//! pty_write never overtake each other; slow ones answer when they finish.
//! The sidecar ends its shells and exits when stdin closes.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::future::Future;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use tokio::runtime::Handle;
use tunneldrive_core::ai::commands as ai;
use tunneldrive_core::ai::{AiSettings, ProviderKind};
use tunneldrive_core::fix::Edit;
use tunneldrive_core::store::{self, Workflow};
use tunneldrive_core::{Core, Sink, pty};

/// Bumped when a message changes shape, so the extension can refuse a mismatch.
const PROTOCOL: u32 = 1;

const USAGE: &str = "usage: tunneldrive-sidecar --data-dir <dir> --cache-dir <dir>";

#[derive(Deserialize)]
struct Request {
    id: u64,
    cmd: String,
    #[serde(default = "no_args")]
    args: Value,
    channel: Option<u64>,
}

fn no_args() -> Value {
    json!({})
}

/// Writes whole lines to stdout and tracks which channels are still open.
#[derive(Clone, Default)]
struct Out {
    open: Arc<Mutex<HashSet<u64>>>,
}

impl Out {
    fn write(&self, message: &Value) {
        let mut stdout = io::stdout().lock();
        let _ = serde_json::to_writer(&mut stdout, message);
        let _ = stdout.write_all(b"\n");
        let _ = stdout.flush();
    }

    fn reply(&self, id: u64, result: Result<Value, String>) {
        self.write(&match result {
            Ok(value) => json!({ "id": id, "ok": value }),
            Err(message) => json!({ "id": id, "error": message }),
        });
    }

    fn sink<T: Serialize + Send + 'static>(&self, channel: u64) -> impl Sink<T> {
        self.open.lock().unwrap().insert(channel);
        let out = self.clone();
        move |event: T| {
            if !out.open.lock().unwrap().contains(&channel) {
                return false;
            }
            out.write(&json!({ "channel": channel, "event": event }));
            true
        }
    }
}

/// Arguments of each command, as the frontend sends them.
macro_rules! args {
    ($($name:ident { $($field:ident: $ty:ty),* $(,)? })*) => {$(
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct $name { $($field: $ty),* }
    )*};
}

args! {
    PtySpawn { session_id: String, cols: u16, rows: u16, cwd: Option<String> }
    PtyWrite { session_id: String, data: String }
    PtyResize { session_id: String, cols: u16, rows: u16 }
    Session { session_id: String }
    ShellContext { session_id: String, cwd: String }
    PathComplete { input: String, cwd: String }
    Limit { limit: usize }
    Command { command: String }
    Id { id: String }
    SaveWorkflow { workflow: Workflow }
    Tabs { tabs: Value }
    Ask { request: ai::AskRequest }
    Fix { request: ai::FixRequest }
    Agent { request: ai::AgentRequest }
    Suggest { request: ai::SuggestRequest }
    FixApply { cwd: String, edits: Vec<Edit> }
    FixUndo { backup: String }
    Settings { settings: AiSettings }
    ApiKey { provider: ProviderKind, key: Option<String> }
    HiddenValue { value: String }
    Models { provider: ProviderKind, base_url: String }
    Secrets { secrets: std::collections::HashMap<String, String> }
    Accounts { accounts: Vec<String> }
    Channels { channels: Vec<u64> }
}

fn parse<T: DeserializeOwned>(args: Value) -> Result<T, String> {
    serde_json::from_value(args).map_err(|e| format!("bad arguments: {e}"))
}

fn to_json<T: Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|e| e.to_string())
}

/// The reply for a command that has finished.
fn now<T: Serialize>(result: Result<T, String>) -> Result<Option<Value>, String> {
    result.and_then(to_json).map(Some)
}

struct Ctx<'a> {
    core: &'a Arc<Core>,
    out: &'a Out,
    rt: &'a Handle,
    id: u64,
}

impl Ctx<'_> {
    /// Replies when `task` finishes, without holding up the requests behind it.
    fn later<T: Serialize>(
        &self,
        task: impl Future<Output = Result<T, String>> + Send + 'static,
    ) -> Result<Option<Value>, String> {
        let (out, id) = (self.out.clone(), self.id);
        self.rt
            .spawn(async move { out.reply(id, task.await.and_then(to_json)) });
        Ok(None)
    }
}

/// Runs one command. `Ok(None)` means the reply comes later.
fn call(ctx: &Ctx, cmd: &str, args: Value, channel: Option<u64>) -> Result<Option<Value>, String> {
    let core = ctx.core;
    let channel = || channel.ok_or_else(|| format!("{cmd} needs a channel"));
    match cmd {
        "pty_spawn" => {
            let a: PtySpawn = parse(args)?;
            let sink = ctx.out.sink(channel()?);
            now(pty::pty_spawn(
                &core.pty,
                a.session_id,
                a.cols,
                a.rows,
                a.cwd,
                sink,
            ))
        }
        "pty_write" => {
            let a: PtyWrite = parse(args)?;
            now(pty::pty_write(&core.pty, a.session_id, a.data))
        }
        "pty_resize" => {
            let a: PtyResize = parse(args)?;
            now(pty::pty_resize(&core.pty, a.session_id, a.cols, a.rows))
        }
        "pty_kill" => {
            let a: Session = parse(args)?;
            now(pty::pty_kill(&core.pty, a.session_id))
        }
        "shell_context" => {
            let a: ShellContext = parse(args)?;
            let core = core.clone();
            ctx.later(async move { pty::shell_context(&core.pty, a.session_id, a.cwd).await })
        }
        "path_complete" => {
            let a: PathComplete = parse(args)?;
            ctx.later(tunneldrive_core::complete::path_complete(a.input, a.cwd))
        }
        "history_load" => now(store::history_load(
            &core.store,
            parse::<Limit>(args)?.limit,
        )),
        "history_add" => now(store::history_add(
            &core.store,
            parse::<Command>(args)?.command,
        )),
        "asks_recent" => now(store::asks_recent(&core.store, parse::<Limit>(args)?.limit)),
        "ask_get" => now(store::ask_get(&core.store, parse::<Id>(args)?.id)),
        "ask_delete" => now(store::ask_delete(&core.store, parse::<Id>(args)?.id)),
        "asks_clear" => now(store::asks_clear(&core.store)),
        "workflows_list" => now(store::workflows_list(&core.store)),
        "workflow_save" => {
            let a: SaveWorkflow = parse(args)?;
            now(store::workflow_save(&core.store, a.workflow))
        }
        "workflow_delete" => now(store::workflow_delete(&core.store, parse::<Id>(args)?.id)),
        "tabs_load" => now(store::tabs_load(&core.store)),
        "tabs_save" => now(store::tabs_save(&core.store, parse::<Tabs>(args)?.tabs)),
        "ai_ask" => {
            let a: Ask = parse(args)?;
            ai::ai_ask(core, a.request, ctx.out.sink(channel()?));
            now(Ok(()))
        }
        "ai_fix" => {
            let a: Fix = parse(args)?;
            ai::ai_fix(core, a.request, ctx.out.sink(channel()?));
            now(Ok(()))
        }
        "ai_agent" => {
            let a: Agent = parse(args)?;
            ai::ai_agent(core, a.request, ctx.out.sink(channel()?));
            now(Ok(()))
        }
        "ai_suggest" => {
            let a: Suggest = parse(args)?;
            ai::ai_suggest(core, a.request, ctx.out.sink(channel()?));
            now(Ok(()))
        }
        "ai_cancel" => {
            ai::ai_cancel(core, parse::<Id>(args)?.id);
            now(Ok(()))
        }
        "fix_apply" => {
            let a: FixApply = parse(args)?;
            let core = core.clone();
            ctx.later(async move { ai::fix_apply(&core, a.cwd, a.edits).await })
        }
        "fix_undo" => {
            let a: FixUndo = parse(args)?;
            let core = core.clone();
            ctx.later(async move { ai::fix_undo(&core, a.backup).await })
        }
        "ai_settings_get" => {
            let core = core.clone();
            ctx.later(async move { ai::ai_settings_get(&core).await })
        }
        "ai_settings_set" => now(ai::ai_settings_set(core, parse::<Settings>(args)?.settings)),
        "api_key_set" => {
            let a: ApiKey = parse(args)?;
            ctx.later(ai::api_key_set(a.provider, a.key))
        }
        // The host keeps secrets itself; from now on they stay in memory, off the keychain.
        "secrets_use" => {
            tunneldrive_core::secrets::use_memory(parse::<Secrets>(args)?.secrets);
            now(Ok(()))
        }
        // A one-time copy of keys saved before the host kept its own.
        "secrets_from_keychain" => {
            let a: Accounts = parse(args)?;
            ctx.later(async move {
                tokio::task::spawn_blocking(move || {
                    tunneldrive_core::secrets::from_keychain(&a.accounts)
                })
                .await
                .map_err(|e| e.to_string())
            })
        }
        "ai_models" => {
            let a: Models = parse(args)?;
            let core = core.clone();
            ctx.later(async move { ai::ai_models(&core, a.provider, a.base_url).await })
        }
        "hidden_value_add" => {
            let a: HiddenValue = parse(args)?;
            let core = core.clone();
            ctx.later(async move { ai::hidden_value_add(&core, a.value).await })
        }
        "hidden_values_clear" => {
            let core = core.clone();
            ctx.later(async move { ai::hidden_values_clear(&core).await })
        }
        "channel_close" => {
            let a: Channels = parse(args)?;
            let mut open = ctx.out.open.lock().unwrap();
            for c in a.channels {
                open.remove(&c);
            }
            now(Ok(()))
        }
        _ => Err(format!("unknown command {cmd}")),
    }
}

fn handle(core: &Arc<Core>, out: &Out, rt: &Handle, line: &str) {
    let value: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => return eprintln!("[tunneldrive-sidecar] unreadable request: {e}"),
    };
    let id = value.get("id").and_then(Value::as_u64);
    let request: Request = match serde_json::from_value(value) {
        Ok(r) => r,
        Err(e) => match id {
            Some(id) => return out.reply(id, Err(format!("bad request: {e}"))),
            None => return eprintln!("[tunneldrive-sidecar] request without an id: {e}"),
        },
    };
    let ctx = Ctx {
        core,
        out,
        rt,
        id: request.id,
    };
    match call(&ctx, &request.cmd, request.args, request.channel) {
        Ok(None) => {}
        Ok(Some(value)) => out.reply(request.id, Ok(value)),
        Err(message) => out.reply(request.id, Err(message)),
    }
}

/// `--data-dir` and `--cache-dir`.
fn dirs(mut args: impl Iterator<Item = String>) -> Result<(PathBuf, PathBuf), String> {
    let (mut data, mut cache) = (None, None);
    while let Some(flag) = args.next() {
        let slot = match flag.as_str() {
            "--data-dir" => &mut data,
            "--cache-dir" => &mut cache,
            _ => return Err(format!("unknown argument {flag}")),
        };
        *slot = Some(PathBuf::from(
            args.next().ok_or(format!("{flag} needs a value"))?,
        ));
    }
    match (data, cache) {
        (Some(data), Some(cache)) => Ok((data, cache)),
        _ => Err("both --data-dir and --cache-dir are required".into()),
    }
}

fn main() -> ExitCode {
    let (data, cache) = match dirs(std::env::args().skip(1)) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("{e}\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    let core = match Core::open(&cache, &data, rt.handle().clone()) {
        Ok(core) => Arc::new(core),
        Err(e) => {
            eprintln!("[tunneldrive-sidecar] {e}");
            return ExitCode::FAILURE;
        }
    };
    let out = Out::default();
    out.write(&json!({
        "ready": { "version": env!("CARGO_PKG_VERSION"), "protocol": PROTOCOL }
    }));

    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if !line.trim().is_empty() {
            handle(&core, &out, rt.handle(), &line);
        }
    }

    core.pty.kill_all();
    rt.shutdown_background();
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(args: &[&str]) -> impl Iterator<Item = String> {
        args.iter()
            .map(|s| s.to_string())
            .collect::<Vec<_>>()
            .into_iter()
    }

    #[test]
    fn reads_both_dirs_in_any_order() {
        let (data, cache) = dirs(strings(&["--cache-dir", "/c", "--data-dir", "/d"])).unwrap();
        assert_eq!((data, cache), (PathBuf::from("/d"), PathBuf::from("/c")));
    }

    #[test]
    fn rejects_missing_or_unknown_arguments() {
        assert!(dirs(strings(&["--data-dir", "/d"])).is_err());
        assert!(dirs(strings(&["--data-dir"])).is_err());
        assert!(dirs(strings(&["--verbose"])).is_err());
    }
}
