//! Tauri commands for asking the AI and managing its settings.

use super::{AiError, AiSettings, ChatRequest, ProviderKind, prompt, provider, stream_chat};
use crate::secrets::{self, KeySource};
use crate::store::{Ask, AskSummary, Store, now_ms};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::async_runtime::{self, JoinHandle};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

const SETTINGS_KEY: &str = "ai";

pub struct AiManager {
    client: Client,
    /// Answers being streamed, by request id, so they can be cancelled.
    tasks: Mutex<HashMap<String, JoinHandle<()>>>,
}

impl AiManager {
    pub fn new() -> Self {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(10))
            // Streams send pings; a long silence means the connection is gone.
            .read_timeout(Duration::from_secs(180))
            .build()
            .expect("HTTP client");
        Self {
            client,
            tasks: Mutex::default(),
        }
    }
}

fn load_settings(store: &Store) -> AiSettings {
    AiSettings::from_json(store.setting(SETTINGS_KEY).ok().flatten().as_deref())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskRequest {
    pub id: String,
    pub question: String,
    /// Terminal context assembled by the frontend (cwd, git, recent blocks).
    pub context: String,
    /// Short description of an attached block, shown with the saved answer.
    pub context_label: Option<String>,
    pub shell: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AiEvent {
    Started {
        provider: String,
        model: String,
    },
    Delta {
        text: String,
    },
    Done {
        ask: AskSummary,
    },
    /// `discard` asks the UI to drop the partial answer (the model declined).
    Error {
        message: String,
        discard: bool,
    },
}

#[tauri::command]
pub fn ai_ask(
    app: AppHandle,
    ai: State<AiManager>,
    store: State<Store>,
    request: AskRequest,
    on_event: Channel<AiEvent>,
) {
    let settings = load_settings(&store);
    let provider = match provider(&settings) {
        Ok(p) => p,
        Err(e) => {
            let _ = on_event.send(AiEvent::Error {
                message: e.message().to_string(),
                discard: false,
            });
            return;
        }
    };
    let model = settings.get(settings.provider).strong_model.clone();
    let client = ai.client.clone();
    let id = request.id.clone();

    // Hold the lock while spawning so the task can't finish and deregister
    // before it is registered.
    let mut tasks = ai.tasks.lock().unwrap();
    let task = async_runtime::spawn(async move {
        let _ = on_event.send(AiEvent::Started {
            provider: provider.name().into(),
            model: model.clone(),
        });
        let system = prompt::system(request.shell.as_deref().unwrap_or("zsh"));
        let messages = [prompt::user_message(&request.context, &request.question)];
        let req = ChatRequest {
            model: &model,
            system: &system,
            messages: &messages,
        };
        let mut answer = String::new();
        let result = stream_chat(provider.as_ref(), &client, &req, |text| {
            answer.push_str(text);
            let _ = on_event.send(AiEvent::Delta { text: text.into() });
        })
        .await;

        let event = match result {
            Ok(()) => {
                let ask = Ask {
                    id: request.id.clone(),
                    question: request.question,
                    answer,
                    context_label: request.context_label,
                    model,
                    created_at: now_ms(),
                };
                if let Err(e) = app.state::<Store>().ask_save(&ask) {
                    eprintln!("[TunnelDrive] saving ask: {e}");
                }
                AiEvent::Done {
                    ask: AskSummary {
                        id: ask.id,
                        question: ask.question,
                    },
                }
            }
            Err(e) => AiEvent::Error {
                discard: matches!(e, AiError::Refused(_)),
                message: e.message().to_string(),
            },
        };
        let _ = on_event.send(event);
        app.state::<AiManager>()
            .tasks
            .lock()
            .unwrap()
            .remove(&request.id);
    });
    tasks.insert(id, task);
}

#[tauri::command]
pub fn ai_cancel(ai: State<AiManager>, id: String) {
    if let Some(task) = ai.tasks.lock().unwrap().remove(&id) {
        task.abort();
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    settings: AiSettings,
    /// Where each provider's API key comes from; absent when there is none.
    keys: HashMap<ProviderKind, Option<KeySource>>,
}

#[tauri::command]
pub async fn ai_settings_get(app: AppHandle) -> Result<SettingsView, String> {
    // Keychain reads can block on a system prompt.
    async_runtime::spawn_blocking(move || {
        let settings = load_settings(&app.state::<Store>());
        let keys = [ProviderKind::Claude, ProviderKind::Openai]
            .into_iter()
            .map(|k| (k, secrets::source(k)))
            .collect();
        SettingsView { settings, keys }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ai_settings_set(store: State<Store>, settings: AiSettings) -> Result<(), String> {
    let json = serde_json::to_string(&settings).map_err(|e| e.to_string())?;
    store
        .set_setting(SETTINGS_KEY, &json)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn api_key_set(provider: ProviderKind, key: Option<String>) -> Result<(), String> {
    async_runtime::spawn_blocking(move || match key.filter(|k| !k.trim().is_empty()) {
        Some(key) => secrets::set(provider, &key),
        None => secrets::delete(provider),
    })
    .await
    .map_err(|e| e.to_string())?
}
