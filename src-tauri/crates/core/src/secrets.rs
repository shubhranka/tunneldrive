//! API keys in the OS keychain. Keys never travel back to the frontend; it only
//! learns whether one is set and where it comes from.

use crate::ai::ProviderKind;
use keyring::Entry;
use serde::Serialize;

const SERVICE: &str = "TunnelDrive";

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum KeySource {
    Keychain,
    /// From ANTHROPIC_API_KEY / OPENAI_API_KEY (only when launched from a shell).
    Env,
}

fn names(kind: ProviderKind) -> Option<(&'static str, &'static str)> {
    match kind {
        ProviderKind::Claude => Some(("claude", "ANTHROPIC_API_KEY")),
        ProviderKind::Openai => Some(("openai", "OPENAI_API_KEY")),
        ProviderKind::Ollama => None,
    }
}

fn entry(account: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, account).map_err(|e| e.to_string())
}

fn lookup(kind: ProviderKind) -> Option<(String, KeySource)> {
    let (account, env) = names(kind)?;
    let stored = entry(account).ok().and_then(|e| e.get_password().ok());
    if let Some(key) = stored.filter(|k| !k.is_empty()) {
        return Some((key, KeySource::Keychain));
    }
    std::env::var(env)
        .ok()
        .filter(|k| !k.is_empty())
        .map(|k| (k, KeySource::Env))
}

pub fn get(kind: ProviderKind) -> Option<String> {
    lookup(kind).map(|(key, _)| key)
}

pub fn source(kind: ProviderKind) -> Option<KeySource> {
    lookup(kind).map(|(_, source)| source)
}

pub fn set(kind: ProviderKind, key: &str) -> Result<(), String> {
    let (account, _) = names(kind).ok_or("this provider doesn't use an API key")?;
    entry(account)?
        .set_password(key.trim())
        .map_err(|e| e.to_string())
}

pub fn delete(kind: ProviderKind) -> Result<(), String> {
    let (account, _) = names(kind).ok_or("this provider doesn't use an API key")?;
    match entry(account)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Keychain account for the exact values the user asked to hide from the AI.
const HIDDEN_VALUES: &str = "hidden-values";

/// The values the user asked to hide from the AI. Like keys, they never go back to the UI.
pub fn hidden_values() -> Vec<String> {
    entry(HIDDEN_VALUES)
        .ok()
        .and_then(|e| e.get_password().ok())
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default()
}

pub fn set_hidden_values(values: &[String]) -> Result<(), String> {
    let entry = entry(HIDDEN_VALUES)?;
    if values.is_empty() {
        return match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        };
    }
    let json = serde_json::to_string(values).map_err(|e| e.to_string())?;
    entry.set_password(&json).map_err(|e| e.to_string())
}
