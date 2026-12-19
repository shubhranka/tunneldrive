//! Commands for asking the AI and managing its settings.

use super::{
    AiError, AiSettings, ChatRequest, Message, ProviderKind, prompt, provider, stream_chat,
};
use crate::agent::{self, Step};
use crate::fix::{self, Edit, Fix};
use crate::secrets::{self, KeySource};
use crate::store::{Ask, AskSummary, Store, now_ms};
use crate::{Core, Sink, context, suggest};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::task::{JoinHandle, spawn_blocking};

const SETTINGS_KEY: &str = "ai";

pub struct AiManager {
    client: Client,
    /// Answers being streamed, by request id, so they can be cancelled.
    tasks: Arc<Mutex<HashMap<String, JoinHandle<()>>>>,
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
            tasks: Arc::default(),
        }
    }
}

impl Default for AiManager {
    fn default() -> Self {
        Self::new()
    }
}

/// Runs `task` in the background, cancellable with `ai_cancel(id)`.
fn track(core: &Core, id: String, task: impl Future<Output = ()> + Send + 'static) {
    let registry = core.ai.tasks.clone();
    // Hold the lock while spawning so the task can't finish and deregister
    // before it is registered.
    let mut tasks = core.ai.tasks.lock().unwrap();
    let key = id.clone();
    let handle = core.rt.spawn(async move {
        task.await;
        registry.lock().unwrap().remove(&key);
    });
    tasks.insert(id, handle);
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

pub fn ai_ask(core: &Core, request: AskRequest, on_event: impl Sink<AiEvent>) {
    let settings = load_settings(&core.store);
    let provider = match provider(&settings) {
        Ok(p) => p,
        Err(e) => {
            on_event.send(AiEvent::Error {
                message: e.message().to_string(),
                discard: false,
            });
            return;
        }
    };
    let model = settings.get(settings.provider).strong_model.clone();
    let client = core.ai.client.clone();
    let id = request.id.clone();
    let store = core.store.clone();

    track(core, id, async move {
        on_event.send(AiEvent::Started {
            provider: provider.name().into(),
            model: model.clone(),
        });
        let system = prompt::system(request.shell.as_deref().unwrap_or("zsh"));
        let messages = [prompt::user_message(&request.context, &request.question)];
        let req = ChatRequest {
            model: &model,
            system: &system,
            messages: &messages,
            json: false,
        };
        let mut answer = String::new();
        let result = stream_chat(provider.as_ref(), &client, &req, |text| {
            answer.push_str(text);
            on_event.send(AiEvent::Delta { text: text.into() });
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
                if let Err(e) = store.ask_save(&ask) {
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
        on_event.send(event);
    });
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FixRequest {
    pub id: String,
    /// Terminal context with the failed command attached.
    pub context: String,
    /// The failed command and its output, searched for file names.
    pub mentions: String,
    /// Absolute directory the command ran in; edits must stay inside it.
    pub cwd: String,
    pub shell: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum FixEvent {
    Started { provider: String, model: String },
    Done { fix: Fix },
    Error { message: String },
}

async fn suggest_fix(
    provider: &dyn super::AiProvider,
    client: &Client,
    model: &str,
    request: FixRequest,
) -> Result<Fix, String> {
    let cwd = PathBuf::from(&request.cwd);
    let (files_cwd, mentions) = (cwd.clone(), request.mentions);
    let files = spawn_blocking(move || fix::file_context(&mentions, &files_cwd))
        .await
        .map_err(|e| e.to_string())?;

    let system = prompt::fix_system(request.shell.as_deref().unwrap_or("zsh"));
    let messages = [prompt::fix_message(&request.context, &files)];
    let req = ChatRequest {
        model,
        system: &system,
        messages: &messages,
        json: true,
    };
    let mut answer = String::new();
    stream_chat(provider, client, &req, |text| answer.push_str(text))
        .await
        .map_err(|e| e.message().to_string())?;
    let fix = fix::parse(&answer)?;
    spawn_blocking(move || fix::validate(fix, &cwd))
        .await
        .map_err(|e| e.to_string())
}

pub fn ai_fix(core: &Core, request: FixRequest, on_event: impl Sink<FixEvent>) {
    let settings = load_settings(&core.store);
    let provider = match provider(&settings) {
        Ok(p) => p,
        Err(e) => {
            on_event.send(FixEvent::Error {
                message: e.message().to_string(),
            });
            return;
        }
    };
    let model = settings.get(settings.provider).strong_model.clone();
    let client = core.ai.client.clone();
    track(core, request.id.clone(), async move {
        on_event.send(FixEvent::Started {
            provider: provider.name().into(),
            model: model.clone(),
        });
        let event = match suggest_fix(provider.as_ref(), &client, &model, request).await {
            Ok(fix) => FixEvent::Done { fix },
            Err(message) => FixEvent::Error { message },
        };
        on_event.send(event);
    });
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRequest {
    pub id: String,
    /// The task and every step so far, as the app keeps them.
    pub messages: Vec<Message>,
    /// Absolute current directory; edits are checked against it.
    pub cwd: Option<String>,
    pub shell: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AgentEvent {
    Started { provider: String, model: String },
    Done { step: Step },
    Error { message: String },
}

async fn agent_step(
    provider: &dyn super::AiProvider,
    client: &Client,
    model: &str,
    request: AgentRequest,
) -> Result<Step, String> {
    let system = prompt::agent_system(request.shell.as_deref().unwrap_or("zsh"));
    let req = ChatRequest {
        model,
        system: &system,
        messages: &request.messages,
        json: true,
    };
    let mut answer = String::new();
    stream_chat(provider, client, &req, |text| answer.push_str(text))
        .await
        .map_err(|e| e.message().to_string())?;
    let step = agent::parse(&answer)?;
    let Some(cwd) = request.cwd else {
        return Ok(step);
    };
    spawn_blocking(move || agent::validate(step, &PathBuf::from(cwd)))
        .await
        .map_err(|e| e.to_string())
}

/// Asks the strong model for the next step of an agent task.
pub fn ai_agent(core: &Core, request: AgentRequest, on_event: impl Sink<AgentEvent>) {
    let settings = load_settings(&core.store);
    let provider = match provider(&settings) {
        Ok(p) => p,
        Err(e) => {
            on_event.send(AgentEvent::Error {
                message: e.message().to_string(),
            });
            return;
        }
    };
    let model = settings.get(settings.provider).strong_model.clone();
    let client = core.ai.client.clone();
    track(core, request.id.clone(), async move {
        on_event.send(AgentEvent::Started {
            provider: provider.name().into(),
            model: model.clone(),
        });
        let event = match agent_step(provider.as_ref(), &client, &model, request).await {
            Ok(step) => AgentEvent::Done { step },
            Err(message) => AgentEvent::Error { message },
        };
        on_event.send(event);
    });
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestRequest {
    pub id: String,
    /// What the user has typed so far.
    pub input: String,
    /// Where they are and their recent commands.
    pub context: String,
    /// Absolute cwd, for the diff behind a `git commit` message.
    pub cwd: Option<String>,
    pub session_id: Option<String>,
    pub shell: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SuggestEvent {
    /// `suggestion` continues the input; None when the model had nothing to add.
    Done {
        suggestion: Option<String>,
    },
    Error {
        message: String,
    },
}

/// Enough of a diff to describe a commit without slowing the fast model down.
const SUGGEST_DIFF_BYTES: usize = 12_000;

/// Completes a command with the fast model; cancellable with `ai_cancel(id)`.
pub fn ai_suggest(core: &Core, request: SuggestRequest, on_event: impl Sink<SuggestEvent>) {
    let settings = load_settings(&core.store);
    let provider = match provider(&settings) {
        Ok(p) => p,
        Err(e) => {
            on_event.send(SuggestEvent::Error {
                message: e.message().to_string(),
            });
            return;
        }
    };
    let model = settings.get(settings.provider).fast_model.clone();
    let client = core.ai.client.clone();
    let path_env = request
        .session_id
        .as_deref()
        .and_then(|id| core.pty.shell_path(id));
    track(core, request.id.clone(), async move {
        let diff = match (suggest::commit_scope(&request.input), request.cwd) {
            (Some(all), Some(cwd)) => spawn_blocking(move || {
                context::git_diff(&cwd, path_env.as_deref(), all, SUGGEST_DIFF_BYTES)
            })
            .await
            .ok()
            .flatten(),
            _ => None,
        };
        let system = prompt::suggest_system(request.shell.as_deref().unwrap_or("zsh"));
        let messages = [prompt::suggest_message(
            &request.context,
            diff.as_deref(),
            &request.input,
        )];
        let req = ChatRequest {
            model: &model,
            system: &system,
            messages: &messages,
            json: false,
        };
        let mut answer = String::new();
        let event =
            match stream_chat(provider.as_ref(), &client, &req, |t| answer.push_str(t)).await {
                Ok(()) => SuggestEvent::Done {
                    suggestion: suggest::completion(&request.input, &answer),
                },
                Err(e) => SuggestEvent::Error {
                    message: e.message().to_string(),
                },
            };
        on_event.send(event);
    });
}

/// Applies a fix's edits; returns the id of the backup `fix_undo` restores.
pub async fn fix_apply(core: &Core, cwd: String, edits: Vec<Edit>) -> Result<String, String> {
    static SEQ: AtomicU32 = AtomicU32::new(0);
    let backups = core.backups.clone();
    let id = format!("{}-{}", now_ms(), SEQ.fetch_add(1, Ordering::Relaxed));
    spawn_blocking(move || fix::apply(PathBuf::from(cwd).as_path(), &edits, &backups, &id))
        .await
        .map_err(|e| e.to_string())?
}

pub async fn fix_undo(core: &Core, backup: String) -> Result<(), String> {
    let backups = core.backups.clone();
    spawn_blocking(move || fix::undo(&backups, &backup))
        .await
        .map_err(|e| e.to_string())?
}

pub fn ai_cancel(core: &Core, id: String) {
    if let Some(task) = core.ai.tasks.lock().unwrap().remove(&id) {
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

pub async fn ai_settings_get(core: &Core) -> Result<SettingsView, String> {
    let store = core.store.clone();
    // Keychain reads can block on a system prompt.
    spawn_blocking(move || {
        let settings = load_settings(&store);
        let keys = [ProviderKind::Claude, ProviderKind::Openai]
            .into_iter()
            .map(|k| (k, secrets::source(k)))
            .collect();
        SettingsView { settings, keys }
    })
    .await
    .map_err(|e| e.to_string())
}

pub fn ai_settings_set(core: &Core, settings: AiSettings) -> Result<(), String> {
    let json = serde_json::to_string(&settings).map_err(|e| e.to_string())?;
    core.store
        .set_setting(SETTINGS_KEY, &json)
        .map_err(|e| e.to_string())
}

pub async fn api_key_set(provider: ProviderKind, key: Option<String>) -> Result<(), String> {
    spawn_blocking(move || match key.filter(|k| !k.trim().is_empty()) {
        Some(key) => secrets::set(provider, &key),
        None => secrets::delete(provider),
    })
    .await
    .map_err(|e| e.to_string())?
}
