//! Which provider and models to use. Stored as JSON in SQLite; API keys live in
//! the OS keychain instead (see secrets.rs).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, Default)]
#[serde(rename_all = "lowercase")]
pub enum ProviderKind {
    #[default]
    Claude,
    Openai,
    Ollama,
}

impl ProviderKind {
    pub fn label(self) -> &'static str {
        match self {
            ProviderKind::Claude => "Claude",
            ProviderKind::Openai => "OpenAI or compatible",
            ProviderKind::Ollama => "Ollama",
        }
    }
}

/// Each provider has a fast model (autosuggest, small jobs) and a strong one
/// (answers, fixes).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSettings {
    pub base_url: String,
    pub fast_model: String,
    pub strong_model: String,
}

impl ProviderSettings {
    fn new(base_url: &str, fast: &str, strong: &str) -> Self {
        Self {
            base_url: base_url.into(),
            fast_model: fast.into(),
            strong_model: strong.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AiSettings {
    pub provider: ProviderKind,
    pub claude: ProviderSettings,
    pub openai: ProviderSettings,
    pub ollama: ProviderSettings,
    /// Suggest a fix automatically when a command fails.
    pub auto_fix: bool,
    /// Complete commands with the fast model when history has no match.
    pub autosuggest: bool,
    /// Send nothing to the model unless the user asks; overrides the two above.
    pub manual_only: bool,
    /// Replace secrets with placeholders before anything is sent (see redact.rs).
    pub mask_secrets: bool,
    /// The user's own patterns to hide, as regular expressions.
    pub hide_patterns: Vec<String>,
    /// The user's commands that take a secret, like `mytool -k {secret}` (see redact.rs).
    pub hide_commands: Vec<String>,
}

impl Default for AiSettings {
    fn default() -> Self {
        Self {
            provider: ProviderKind::Claude,
            claude: ProviderSettings::new(
                "https://api.anthropic.com",
                "claude-haiku-5-5",
                "claude-opus-5-5",
            ),
            openai: ProviderSettings::new("https://api.openai.com/v1", "gpt-5-mini", "gpt-5"),
            ollama: ProviderSettings::new("http://localhost:11434", "llama3.2", "llama3.2"),
            auto_fix: true,
            autosuggest: true,
            manual_only: false,
            mask_secrets: true,
            hide_patterns: Vec::new(),
            hide_commands: Vec::new(),
        }
    }
}

impl AiSettings {
    pub fn get(&self, kind: ProviderKind) -> &ProviderSettings {
        match kind {
            ProviderKind::Claude => &self.claude,
            ProviderKind::Openai => &self.openai,
            ProviderKind::Ollama => &self.ollama,
        }
    }

    /// Whether the chosen provider can't answer without an API key: Claude and
    /// OpenAI's own servers need one; local OpenAI-compatible servers often don't.
    pub fn needs_key(&self) -> bool {
        match self.provider {
            ProviderKind::Claude => true,
            ProviderKind::Openai => self.openai.base_url.contains("api.openai.com"),
            ProviderKind::Ollama => false,
        }
    }

    /// Reads stored settings, falling back to defaults for anything missing or unreadable.
    pub fn from_json(json: Option<&str>) -> Self {
        json.and_then(|j| serde_json::from_str(j).ok())
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        let s = AiSettings::from_json(Some(r#"{"provider":"ollama"}"#));
        assert_eq!(s.provider, ProviderKind::Ollama);
        assert_eq!(s.claude.strong_model, "claude-opus-5-5");
        assert!(s.auto_fix && s.autosuggest && !s.manual_only && s.mask_secrets);
        assert_eq!(
            AiSettings::from_json(Some("not json")),
            AiSettings::default()
        );
    }

    #[test]
    fn compatible_servers_may_go_without_a_key() {
        let mut s = AiSettings::default();
        assert!(s.needs_key());
        s.provider = ProviderKind::Openai;
        assert!(s.needs_key());
        s.openai.base_url = "http://localhost:1234/v1".into();
        assert!(!s.needs_key());
        s.provider = ProviderKind::Ollama;
        assert!(!s.needs_key());
    }
}
