//! The desktop app: Tauri commands over the shared backend in `tunneldrive-core`.

mod update;

use tauri::Manager;
use tauri::ipc::{Channel, IpcResponse};
use tauri::{AppHandle, State};
use tunneldrive_core::ai::commands::{
    self as ai, AgentEvent, AgentRequest, AiEvent, AskRequest, FixEvent, FixRequest, SettingsView,
    SuggestEvent, SuggestRequest,
};
use tunneldrive_core::ai::{AiSettings, ProviderKind};
use tunneldrive_core::complete::{self, Completion};
use tunneldrive_core::context::ShellContext;
use tunneldrive_core::fix::Edit;
use tunneldrive_core::pty::{self, PtyEvent};
use tunneldrive_core::shell_integration::ShellKind;
use tunneldrive_core::store::{self, Ask, AskSummary, Workflow};
use tunneldrive_core::{Core, Sink};

type Res<T> = Result<T, String>;

fn sink<T: IpcResponse + Send + Sync + 'static>(channel: Channel<T>) -> impl Sink<T> {
    move |event| channel.send(event).is_ok()
}

#[tauri::command]
fn pty_spawn(
    core: State<Core>,
    session_id: String,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    on_event: Channel<Vec<PtyEvent>>,
) -> Res<ShellKind> {
    pty::pty_spawn(&core.pty, session_id, cols, rows, cwd, sink(on_event))
}

#[tauri::command]
fn pty_write(core: State<Core>, session_id: String, data: String) -> Res<()> {
    pty::pty_write(&core.pty, session_id, data)
}

#[tauri::command]
fn pty_resize(core: State<Core>, session_id: String, cols: u16, rows: u16) -> Res<()> {
    pty::pty_resize(&core.pty, session_id, cols, rows)
}

#[tauri::command]
fn pty_kill(core: State<Core>, session_id: String) -> Res<()> {
    pty::pty_kill(&core.pty, session_id)
}

#[tauri::command]
fn pty_end_input(core: State<Core>, session_id: String) -> Res<()> {
    pty::pty_end_input(&core.pty, session_id)
}

#[tauri::command]
fn pty_terminate(core: State<Core>, session_id: String) -> Res<()> {
    pty::pty_terminate(&core.pty, session_id)
}

#[tauri::command]
async fn shell_context(
    core: State<'_, Core>,
    session_id: String,
    cwd: String,
) -> Res<ShellContext> {
    pty::shell_context(&core.pty, session_id, cwd).await
}

#[tauri::command]
async fn path_complete(input: String, cwd: String) -> Res<Option<Completion>> {
    complete::path_complete(input, cwd).await
}

#[tauri::command]
fn history_load(core: State<Core>, limit: usize) -> Res<Vec<String>> {
    store::history_load(&core.store, limit)
}

#[tauri::command]
fn history_add(core: State<Core>, command: String) -> Res<()> {
    store::history_add(&core.store, command)
}

#[tauri::command]
fn asks_recent(core: State<Core>, limit: usize) -> Res<Vec<AskSummary>> {
    store::asks_recent(&core.store, limit)
}

#[tauri::command]
fn ask_get(core: State<Core>, id: String) -> Res<Option<Ask>> {
    store::ask_get(&core.store, id)
}

#[tauri::command]
fn ask_delete(core: State<Core>, id: String) -> Res<()> {
    store::ask_delete(&core.store, id)
}

#[tauri::command]
fn asks_clear(core: State<Core>) -> Res<()> {
    store::asks_clear(&core.store)
}

#[tauri::command]
fn workflows_list(core: State<Core>) -> Res<Vec<Workflow>> {
    store::workflows_list(&core.store)
}

#[tauri::command]
fn workflow_save(core: State<Core>, workflow: Workflow) -> Res<()> {
    store::workflow_save(&core.store, workflow)
}

#[tauri::command]
fn workflow_delete(core: State<Core>, id: String) -> Res<()> {
    store::workflow_delete(&core.store, id)
}

#[tauri::command]
fn tabs_load(core: State<Core>) -> Res<Option<serde_json::Value>> {
    store::tabs_load(&core.store)
}

#[tauri::command]
fn tabs_save(core: State<Core>, tabs: serde_json::Value) -> Res<()> {
    store::tabs_save(&core.store, tabs)
}

#[tauri::command]
fn ai_ask(core: State<Core>, request: AskRequest, on_event: Channel<AiEvent>) {
    ai::ai_ask(&core, request, sink(on_event))
}

#[tauri::command]
fn ai_cancel(core: State<Core>, id: String) {
    ai::ai_cancel(&core, id)
}

#[tauri::command]
fn ai_fix(core: State<Core>, request: FixRequest, on_event: Channel<FixEvent>) {
    ai::ai_fix(&core, request, sink(on_event))
}

#[tauri::command]
fn ai_agent(core: State<Core>, request: AgentRequest, on_event: Channel<AgentEvent>) {
    ai::ai_agent(&core, request, sink(on_event))
}

#[tauri::command]
fn ai_suggest(core: State<Core>, request: SuggestRequest, on_event: Channel<SuggestEvent>) {
    ai::ai_suggest(&core, request, sink(on_event))
}

#[tauri::command]
async fn fix_apply(core: State<'_, Core>, cwd: String, edits: Vec<Edit>) -> Res<String> {
    ai::fix_apply(&core, cwd, edits).await
}

#[tauri::command]
async fn fix_undo(core: State<'_, Core>, backup: String) -> Res<()> {
    ai::fix_undo(&core, backup).await
}

#[tauri::command]
async fn ai_settings_get(core: State<'_, Core>) -> Res<SettingsView> {
    ai::ai_settings_get(&core).await
}

#[tauri::command]
fn ai_settings_set(core: State<Core>, settings: AiSettings) -> Res<()> {
    ai::ai_settings_set(&core, settings)
}

#[tauri::command]
async fn api_key_set(provider: ProviderKind, key: Option<String>) -> Res<()> {
    ai::api_key_set(provider, key).await
}

#[tauri::command]
async fn hidden_value_add(core: State<'_, Core>, value: String) -> Res<()> {
    ai::hidden_value_add(&core, value).await
}

#[tauri::command]
async fn hidden_values_clear(core: State<'_, Core>) -> Res<()> {
    ai::hidden_values_clear(&core).await
}

fn open(app: &AppHandle) -> Result<Core, Box<dyn std::error::Error>> {
    let rt = tauri::async_runtime::handle().inner().clone();
    Core::open(
        &app.path().app_cache_dir()?,
        &app.path().app_data_dir()?,
        rt,
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Waiting::default())
        .setup(|app| {
            app.manage(open(app.handle())?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty_spawn,
            pty_write,
            pty_resize,
            pty_kill,
            pty_end_input,
            pty_terminate,
            shell_context,
            path_complete,
            history_load,
            history_add,
            asks_recent,
            ask_get,
            ask_delete,
            asks_clear,
            workflows_list,
            workflow_save,
            workflow_delete,
            tabs_load,
            tabs_save,
            ai_ask,
            ai_cancel,
            ai_fix,
            ai_agent,
            ai_suggest,
            fix_apply,
            fix_undo,
            ai_settings_get,
            ai_settings_set,
            api_key_set,
            hidden_value_add,
            hidden_values_clear,
            update::update_fetch,
            update::update_restart,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
