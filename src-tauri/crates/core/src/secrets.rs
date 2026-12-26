//! API keys in the OS keychain. Keys never travel back to the frontend; it only
//! learns whether one is set and where it comes from.
//!
//! Each keychain item is read at most once per process: on macOS every read by
//! an unsigned build can ask for the login password. A host with its own secret
//! storage (the VS Code extension) hands secrets over with [`use_memory`]
//! instead, and the keychain is never touched, apart from a one-time copy of
//! what's already there ([`from_keychain`]).

use crate::ai::ProviderKind;
use keyring::Entry;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

const SERVICE: &str = "TunnelDrive";

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum KeySource {
    /// Stored by TunnelDrive: in the keychain, or in the host's secret storage.
    Keychain,
    /// From ANTHROPIC_API_KEY / OPENAI_API_KEY (only when launched from a shell).
    Env,
}

#[derive(Default)]
struct Store {
    /// Secrets come from the host; the keychain is never read or written.
    memory_only: bool,
    /// By account; `None` is known to be absent.
    cache: HashMap<String, Option<String>>,
}

static STORE: LazyLock<Mutex<Store>> = LazyLock::new(Mutex::default);

/// Keeps secrets in memory only, starting with `secrets` (by account: `claude`,
/// `openai`, `hidden-values`; empty means none). Later calls replace the ones given.
pub fn use_memory(secrets: HashMap<String, String>) {
    let mut store = STORE.lock().unwrap();
    store.memory_only = true;
    for (account, value) in secrets {
        store
            .cache
            .insert(account, Some(value).filter(|v| !v.is_empty()));
    }
}

/// The accounts TunnelDrive keeps: one per provider key, and the hidden values.
const ACCOUNTS: [&str; 3] = ["claude", "openai", HIDDEN_VALUES];

/// What the keychain holds for `accounts`, for a host moving secrets into its own
/// storage. Each item read may ask for the login password, once.
pub fn from_keychain(accounts: &[String]) -> HashMap<String, String> {
    accounts
        .iter()
        .filter(|a| ACCOUNTS.contains(&a.as_str()))
        .filter_map(|account| {
            let value = entry(account).ok()?.get_password().ok()?;
            (!value.is_empty()).then(|| (account.clone(), value))
        })
        .collect()
}

fn read(account: &str) -> Option<String> {
    // Held across the keychain read, so concurrent requests share one prompt.
    let mut store = STORE.lock().unwrap();
    if let Some(value) = store.cache.get(account) {
        return value.clone();
    }
    if store.memory_only {
        return None;
    }
    let value = entry(account)
        .ok()
        .and_then(|e| e.get_password().ok())
        .filter(|v| !v.is_empty());
    store.cache.insert(account.into(), value.clone());
    value
}

/// Stores a secret, or removes it with `None`.
fn write(account: &str, value: Option<&str>) -> Result<(), String> {
    let mut store = STORE.lock().unwrap();
    if !store.memory_only {
        let entry = entry(account)?;
        match value {
            Some(value) => entry.set_password(value).map_err(|e| e.to_string())?,
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(e) => return Err(e.to_string()),
            },
        }
    }
    store.cache.insert(account.into(), value.map(String::from));
    Ok(())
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
    if let Some(key) = read(account) {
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
    write(account, Some(key.trim()))
}

pub fn delete(kind: ProviderKind) -> Result<(), String> {
    let (account, _) = names(kind).ok_or("this provider doesn't use an API key")?;
    write(account, None)
}

/// Keychain account for the exact values the user asked to hide from the AI.
const HIDDEN_VALUES: &str = "hidden-values";

/// The values the user asked to hide from the AI. Like keys, they never go back to the UI.
pub fn hidden_values() -> Vec<String> {
    read(HIDDEN_VALUES)
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default()
}

pub fn set_hidden_values(values: &[String]) -> Result<(), String> {
    if values.is_empty() {
        return write(HIDDEN_VALUES, None);
    }
    let json = serde_json::to_string(values).map_err(|e| e.to_string())?;
    write(HIDDEN_VALUES, Some(&json))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_secrets_never_touch_the_keychain() {
        use_memory(HashMap::from([
            ("claude".into(), "sk-test".into()),
            ("openai".into(), String::new()),
        ]));
        assert_eq!(get(ProviderKind::Claude).as_deref(), Some("sk-test"));
        set(ProviderKind::Openai, " sk-other ").unwrap();
        assert_eq!(get(ProviderKind::Openai).as_deref(), Some("sk-other"));
        delete(ProviderKind::Openai).unwrap();
        set_hidden_values(&["corp-123456".into()]).unwrap();
        assert_eq!(hidden_values(), ["corp-123456"]);
    }
}
