//! Updates from the latest GitHub release. They are checked against the public key
//! in tauri.conf.json, so only builds signed with our key are installed.

use std::sync::Mutex;
use tauri::utils::config::BundleType;
use tauri::utils::platform::bundle_type;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// A downloaded update that is installed when the user restarts.
#[derive(Default)]
pub struct Waiting(Mutex<Option<(Update, Vec<u8>)>>);

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

async fn install(update: Update, bytes: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || update.install(bytes))
        .await
        .map_err(err)?
        .map_err(err)
}

/// Downloads a newer version if there is one and returns its number. It takes
/// effect the next time the app starts.
#[tauri::command]
pub async fn update_fetch(
    app: AppHandle,
    waiting: State<'_, Waiting>,
) -> Result<Option<String>, String> {
    if cfg!(debug_assertions) {
        return Ok(None);
    }
    let Some(update) = app.updater().map_err(err)?.check().await.map_err(err)? else {
        return Ok(None);
    };
    let version = update.version.clone();
    let bytes = update.download(|_, _| {}, || {}).await.map_err(err)?;
    if matches!(bundle_type(), Some(BundleType::Deb | BundleType::Rpm)) {
        // System packages ask for the admin password, so wait for the user's click.
        *waiting.0.lock().unwrap() = Some((update, bytes));
    } else {
        install(update, bytes).await?;
    }
    Ok(Some(version))
}

/// Restarts into the downloaded version.
#[tauri::command]
pub async fn update_restart(app: AppHandle, waiting: State<'_, Waiting>) -> Result<(), String> {
    let update = waiting.0.lock().unwrap().take();
    if let Some((update, bytes)) = update {
        if let Err(e) = install(update.clone(), bytes.clone()).await {
            // Such as a dismissed password prompt: keep it for another try.
            *waiting.0.lock().unwrap() = Some((update, bytes));
            return Err(e);
        }
    }
    app.restart()
}
