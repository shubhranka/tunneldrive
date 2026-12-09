mod agent;
mod ai;
mod context;
mod fix;
mod parser;
mod pty;
mod secrets;
mod shell_integration;
mod store;
mod suggest;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_cache_dir()?.join("shell-integration");
            shell_integration::install(&dir)?;
            app.manage(pty::PtyManager::new(dir));

            let data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data)?;
            app.manage(store::Store::open(&data.join("tunneldrive.db"))?);
            app.manage(ai::commands::AiManager::new());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::shell_context,
            store::history_load,
            store::history_add,
            store::asks_recent,
            store::ask_get,
            store::ask_delete,
            store::asks_clear,
            store::workflows_list,
            store::workflow_save,
            store::workflow_delete,
            store::tabs_load,
            store::tabs_save,
            ai::commands::ai_ask,
            ai::commands::ai_cancel,
            ai::commands::ai_fix,
            ai::commands::ai_agent,
            ai::commands::ai_suggest,
            ai::commands::fix_apply,
            ai::commands::fix_undo,
            ai::commands::ai_settings_get,
            ai::commands::ai_settings_set,
            ai::commands::api_key_set,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
