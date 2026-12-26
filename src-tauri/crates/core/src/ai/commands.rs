//! Commands for asking the AI and managing its settings.

use super::{
    AiError, AiSettings, ChatRequest, Message, ProviderKind, prompt, provider, stream_chat,
};
use crate::agent::{self, Step};
use crate::fix::{self, Edit, Fix};
use crate::redact::{self, Masking, Redactor};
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
    masks: MaskSource,
}

/// What requests need to hide secrets: the placeholder table, and the user's
/// exact values from the keychain, read once.
#[derive(Clone, Default)]
struct MaskSource {
    redactor: Arc<Redactor>,
    values: Arc<Mutex<Option<Vec<String>>>>,
}

impl MaskSource {
    /// The user's hidden values; reads the keychain the first time.
    fn values(&self) -> Vec<String> {
        let mut cached = self.values.lock().unwrap();
        cached.get_or_insert_with(secrets::hidden_values).clone()
    }

    /// Masking for one request, following the settings.
    async fn masking(&self, settings: &AiSettings) -> Masking {
        if !settings.mask_secrets {
            return Masking::off(self.redactor.clone());
        }
        // Checked when saved; an invalid one is skipped rather than failing every request.
        let patterns = settings
            .hide_patterns
            .iter()
            .filter_map(|p| redact::compile(std::slice::from_ref(p)).ok())
            .flatten();
        let commands = settings
            .hide_commands
            .iter()
            .filter_map(|t| redact::compile_command(t.trim()).ok());
        let patterns = patterns.chain(commands).collect();
        let source = self.clone();
        let values = spawn_blocking(move || source.values())
            .await
            .unwrap_or_default();
        Masking::new(self.redactor.clone(), true, values, patterns)
    }
}

fn mask_messages(masking: &mut Masking, messages: &[Message]) -> Vec<Message> {
    messages
        .iter()
        .map(|m| Message {
            role: m.role,
            content: masking.mask(&m.content),
        })
        .collect()
}

/// Tells the model about placeholders when the request has any.
fn system_for(system: String, masking: &Masking) -> String {
    if masking.hidden() == 0 {
        return system;
    }
    format!("{system}\n\n{}", prompt::PLACEHOLDERS)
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
            masks: MaskSource::default(),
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
    /// `hidden`: how many secrets were replaced before sending.
    Started {
        provider: String,
        model: String,
        hidden: usize,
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
    let masks = core.ai.masks.clone();

    track(core, id, async move {
        let mut masking = masks.masking(&settings).await;
        let message = prompt::user_message(&request.context, &request.question);
        let messages = mask_messages(&mut masking, &[message]);
        on_event.send(AiEvent::Started {
            provider: provider.name().into(),
            model: model.clone(),
            hidden: masking.hidden(),
        });
        let system = system_for(
            prompt::system(request.shell.as_deref().unwrap_or("zsh")),
            &masking,
        );
        let req = ChatRequest {
            model: &model,
            system: &system,
            messages: &messages,
            json: false,
        };
        let mut answer = String::new();
        // The user sees the real values; only the model saw placeholders.
        let mut unmask = masking.stream();
        let mut deliver = |text: String| {
            if !text.is_empty() {
                answer.push_str(&text);
                on_event.send(AiEvent::Delta { text });
            }
        };
        let result = stream_chat(provider.as_ref(), &client, &req, |text| {
            deliver(unmask.feed(text));
        })
        .await;
        if result.is_ok() {
            deliver(unmask.finish());
        }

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
    Started {
        provider: String,
        model: String,
        hidden: usize,
    },
    Done {
        fix: Fix,
    },
    Error {
        message: String,
    },
}

async fn suggest_fix(
    provider: &dyn super::AiProvider,
    client: &Client,
    model: &str,
    request: FixRequest,
    mut masking: Masking,
    started: impl FnOnce(usize),
) -> Result<Fix, String> {
    let cwd = PathBuf::from(&request.cwd);
    let (files_cwd, mentions) = (cwd.clone(), request.mentions);
    let files = spawn_blocking(move || fix::file_context(&mentions, &files_cwd))
        .await
        .map_err(|e| e.to_string())?;

    // The files are masked too, so a .env named in an error stays private;
    // edits come back with the real text and still match the files.
    let messages = mask_messages(
        &mut masking,
        &[prompt::fix_message(&request.context, &files)],
    );
    started(masking.hidden());
    let system = system_for(
        prompt::fix_system(request.shell.as_deref().unwrap_or("zsh")),
        &masking,
    );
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
    let fix = fix::parse(&masking.unmask_json(&answer))?;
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
    let masks = core.ai.masks.clone();
    track(core, request.id.clone(), async move {
        let masking = masks.masking(&settings).await;
        let started = |hidden| {
            on_event.send(FixEvent::Started {
                provider: provider.name().into(),
                model: model.clone(),
                hidden,
            });
        };
        let fixed = suggest_fix(
            provider.as_ref(),
            &client,
            &model,
            request,
            masking,
            started,
        );
        let event = match fixed.await {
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
    Started {
        provider: String,
        model: String,
        hidden: usize,
    },
    Done {
        step: Step,
    },
    Error {
        message: String,
    },
}

async fn agent_step(
    provider: &dyn super::AiProvider,
    client: &Client,
    model: &str,
    request: AgentRequest,
    mut masking: Masking,
    started: impl FnOnce(usize),
) -> Result<Step, String> {
    // The app keeps the conversation with real values; each step masks all of it.
    let messages = mask_messages(&mut masking, &request.messages);
    started(masking.hidden());
    let system = system_for(
        prompt::agent_system(request.shell.as_deref().unwrap_or("zsh")),
        &masking,
    );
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
    let step = agent::parse(&masking.unmask_json(&answer))?;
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
    let masks = core.ai.masks.clone();
    track(core, request.id.clone(), async move {
        let masking = masks.masking(&settings).await;
        let started = |hidden| {
            on_event.send(AgentEvent::Started {
                provider: provider.name().into(),
                model: model.clone(),
                hidden,
            });
        };
        let step = agent_step(
            provider.as_ref(),
            &client,
            &model,
            request,
            masking,
            started,
        );
        let event = match step.await {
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
    let masks = core.ai.masks.clone();
    track(core, request.id.clone(), async move {
        let mut masking = masks.masking(&settings).await;
        let diff = match (suggest::commit_scope(&request.input), request.cwd) {
            (Some(all), Some(cwd)) => spawn_blocking(move || {
                context::git_diff(&cwd, path_env.as_deref(), all, SUGGEST_DIFF_BYTES)
            })
            .await
            .ok()
            .flatten(),
            _ => None,
        };
        let message = prompt::suggest_message(&request.context, diff.as_deref(), &request.input);
        let messages = mask_messages(&mut masking, &[message]);
        let system = system_for(
            prompt::suggest_system(request.shell.as_deref().unwrap_or("zsh")),
            &masking,
        );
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
                    suggestion: suggest::completion(&request.input, &masking.unmask(&answer)),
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
    /// How many exact values the user asked to hide; the values stay in the keychain.
    hidden_values: usize,
}

pub async fn ai_settings_get(core: &Core) -> Result<SettingsView, String> {
    let store = core.store.clone();
    let masks = core.ai.masks.clone();
    // Keychain reads can block on a system prompt.
    spawn_blocking(move || {
        let settings = load_settings(&store);
        let keys = [ProviderKind::Claude, ProviderKind::Openai]
            .into_iter()
            .map(|k| (k, secrets::source(k)))
            .collect();
        let hidden_values = masks.values().len();
        SettingsView {
            settings,
            keys,
            hidden_values,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

pub fn ai_settings_set(core: &Core, settings: AiSettings) -> Result<(), String> {
    redact::compile(&settings.hide_patterns)?;
    redact::compile_commands(&settings.hide_commands)?;
    let json = serde_json::to_string(&settings).map_err(|e| e.to_string())?;
    core.store
        .set_setting(SETTINGS_KEY, &json)
        .map_err(|e| e.to_string())
}

/// The models a server offers, so they can be picked instead of typed. `base_url`
/// is the address being set up, which may not be saved yet.
pub async fn ai_models(
    core: &Core,
    provider: ProviderKind,
    base_url: String,
) -> Result<Vec<String>, String> {
    let base = base_url.trim().trim_end_matches('/').to_string();
    // Keychain reads can block on a system prompt.
    let key = spawn_blocking(move || secrets::get(provider))
        .await
        .map_err(|e| e.to_string())?;
    let client = &core.ai.client;
    let request = match provider {
        ProviderKind::Claude => client
            .get(format!("{base}/v1/models?limit=1000"))
            .header("x-api-key", key.unwrap_or_default())
            .header("anthropic-version", super::claude::API_VERSION),
        ProviderKind::Openai => {
            let request = client.get(format!("{base}/models"));
            match key {
                Some(key) => request.bearer_auth(key),
                None => request,
            }
        }
        ProviderKind::Ollama => client.get(format!("{base}/api/tags")),
    };
    let response = request
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Couldn't reach {base}: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!(
            "{base} answered {status} when asked for its models"
        ));
    }
    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("{base} sent a model list TunnelDrive can't read: {e}"))?;
    Ok(model_ids(provider, &body))
}

/// Ollama lists `models[].name`; Claude and OpenAI-style servers list `data[].id`.
fn model_ids(provider: ProviderKind, body: &serde_json::Value) -> Vec<String> {
    let (list, field) = match provider {
        ProviderKind::Ollama => ("models", "name"),
        _ => ("data", "id"),
    };
    let mut ids: Vec<String> = body[list]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| m[field].as_str().map(String::from))
        .collect();
    ids.sort();
    ids.dedup();
    ids
}

pub async fn api_key_set(provider: ProviderKind, key: Option<String>) -> Result<(), String> {
    spawn_blocking(move || match key.filter(|k| !k.trim().is_empty()) {
        Some(key) => secrets::set(provider, &key),
        None => secrets::delete(provider),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Shortest value the user can ask to hide; shorter ones would hide ordinary text.
const MIN_HIDDEN_VALUE: usize = 4;

/// Adds an exact value to hide from the AI, kept in the keychain.
pub async fn hidden_value_add(core: &Core, value: String) -> Result<(), String> {
    let value = value.trim().to_string();
    if value.chars().count() < MIN_HIDDEN_VALUE {
        return Err(format!(
            "Values to hide need at least {MIN_HIDDEN_VALUE} characters"
        ));
    }
    let masks = core.ai.masks.clone();
    spawn_blocking(move || {
        let mut values = masks.values();
        if !values.contains(&value) {
            values.push(value);
        }
        secrets::set_hidden_values(&values)?;
        *masks.values.lock().unwrap() = Some(values);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub async fn hidden_values_clear(core: &Core) -> Result<(), String> {
    let masks = core.ai.masks.clone();
    spawn_blocking(move || {
        secrets::set_hidden_values(&[])?;
        *masks.values.lock().unwrap() = Some(Vec::new());
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_model_lists() {
        use super::{ProviderKind, model_ids};
        use serde_json::json;
        let openai = json!({ "data": [{ "id": "b" }, { "id": "a" }, { "object": "model" }] });
        assert_eq!(model_ids(ProviderKind::Openai, &openai), ["a", "b"]);
        let ollama = json!({ "models": [{ "name": "llama3.2:latest" }] });
        assert_eq!(
            model_ids(ProviderKind::Ollama, &ollama),
            ["llama3.2:latest"]
        );
        assert!(model_ids(ProviderKind::Claude, &json!({})).is_empty());
    }

    use super::*;

    /// A fix for a file holding a secret: the model only sees the placeholder,
    /// and its edit, written with the placeholder, still applies to the real file.
    #[test]
    fn fixes_files_with_secrets_without_sending_them() {
        let dir = std::env::temp_dir().join(format!("td-mask-fix-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(".env"), "API_KEY=s3cr3t-value\nPORT=80\n").unwrap();

        let mut masking = Masking::new(Arc::new(Redactor::new()), true, Vec::new(), Vec::new());
        let files = fix::file_context("Error in .env: PORT must be above 1024", &dir);
        assert!(files.contains("s3cr3t-value"), "the file was read: {files}");
        let sent = mask_messages(&mut masking, &[prompt::fix_message("", &files)]);
        assert!(!sent[0].content.contains("s3cr3t-value"));
        assert!(sent[0].content.contains("API_KEY=__SECRET_1__"));
        assert!(system_for("sys".into(), &masking).contains("__SECRET_1__ are secrets"));

        let answer = r#"{"explanation": "Port too low.", "edits": [{"path": ".env",
            "old": "API_KEY=__SECRET_1__\nPORT=80", "new": "API_KEY=__SECRET_1__\nPORT=8080"}],
            "command": "API_KEY=__SECRET_1__ npm start"}"#;
        let fix = fix::validate(fix::parse(&masking.unmask_json(answer)).unwrap(), &dir);
        assert_eq!(fix.edits.len(), 1, "{:?}", fix.note);
        assert_eq!(fix.edits[0].new, "API_KEY=s3cr3t-value\nPORT=8080");
        assert_eq!(
            fix.command.as_deref(),
            Some("API_KEY=s3cr3t-value npm start")
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rejects_invalid_patterns_on_save() {
        let settings = AiSettings {
            hide_patterns: vec!["[".into()],
            ..AiSettings::default()
        };
        assert!(redact::compile(&settings.hide_patterns).is_err());
    }
}
