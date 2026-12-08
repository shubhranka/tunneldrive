mod context;
mod parser;
mod pty;
mod shell_integration;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_cache_dir()?.join("shell-integration");
            shell_integration::install(&dir)?;
            app.manage(pty::PtyManager::new(dir));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::shell_context,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
