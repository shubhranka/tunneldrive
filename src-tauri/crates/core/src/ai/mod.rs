//! Pluggable AI providers with streaming answers.

mod claude;
pub mod commands;
mod ollama;
mod openai;
pub mod prompt;
pub mod settings;
mod sse;

use futures_util::StreamExt;
use reqwest::{Client, RequestBuilder, StatusCode};
use serde::{Deserialize, Serialize};

pub use settings::{AiSettings, ProviderKind};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub role: Role,
    pub content: String,
}

pub struct ChatRequest<'a> {
    pub model: &'a str,
    pub system: &'a str,
    pub messages: &'a [Message],
    /// Ask for a JSON object (providers without a JSON mode rely on the prompt).
    pub json: bool,
}

/// One decoded piece of a streamed answer.
#[derive(Debug, PartialEq)]
pub enum Chunk {
    Text(String),
    Done,
    Error(String),
    /// The model declined; text streamed so far should be discarded.
    Refused(String),
}

pub trait Decoder: Send {
    fn feed(&mut self, chunk: &[u8]) -> Vec<Chunk>;
}

pub trait AiProvider: Send + Sync {
    fn name(&self) -> &'static str;
    /// Builds the streaming HTTP request.
    fn request(&self, client: &Client, req: &ChatRequest) -> RequestBuilder;
    /// Decodes the response body into chunks.
    fn decoder(&self) -> Box<dyn Decoder>;

    fn connect_error(&self, error: &reqwest::Error) -> String {
        format!("Couldn't reach {}: {error}", self.name())
    }
}

#[derive(Debug, PartialEq)]
pub enum AiError {
    Failed(String),
    Refused(String),
}

impl AiError {
    pub fn message(&self) -> &str {
        match self {
            AiError::Failed(m) | AiError::Refused(m) => m,
        }
    }
}

/// Picks the provider from settings. Fails when a provider that needs an API key has none.
pub fn provider(settings: &AiSettings) -> Result<Box<dyn AiProvider>, AiError> {
    let kind = settings.provider;
    let base_url = settings
        .get(kind)
        .base_url
        .trim_end_matches('/')
        .to_string();
    let key = || {
        crate::secrets::get(kind).ok_or_else(|| {
            AiError::Failed(format!(
                "Add your {} API key in the AI settings.",
                kind.label()
            ))
        })
    };
    Ok(match kind {
        ProviderKind::Claude => Box::new(claude::Claude {
            base_url,
            api_key: key()?,
        }),
        ProviderKind::Openai => Box::new(openai::OpenAi {
            base_url,
            api_key: if settings.needs_key() {
                Some(key()?)
            } else {
                crate::secrets::get(kind)
            },
        }),
        ProviderKind::Ollama => Box::new(ollama::Ollama { base_url }),
    })
}

/// Streams an answer, calling `on_text` for each piece of text.
pub async fn stream_chat(
    provider: &dyn AiProvider,
    client: &Client,
    req: &ChatRequest<'_>,
    mut on_text: impl FnMut(&str),
) -> Result<(), AiError> {
    let response = provider
        .request(client, req)
        .send()
        .await
        .map_err(|e| AiError::Failed(provider.connect_error(&e)))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(AiError::Failed(http_error(provider.name(), status, &body)));
    }

    let mut decoder = provider.decoder();
    let mut body = response.bytes_stream();
    while let Some(bytes) = body.next().await {
        let bytes = bytes.map_err(|e| AiError::Failed(format!("The connection dropped: {e}")))?;
        for chunk in decoder.feed(&bytes) {
            match chunk {
                Chunk::Text(text) => on_text(&text),
                Chunk::Done => return Ok(()),
                Chunk::Error(message) => return Err(AiError::Failed(message)),
                Chunk::Refused(message) => return Err(AiError::Refused(message)),
            }
        }
    }
    Err(AiError::Failed(
        "The connection closed before the answer finished.".into(),
    ))
}

/// Turns an error response into a message for the user.
fn http_error(name: &str, status: StatusCode, body: &str) -> String {
    let parsed: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
    let detail = parsed["error"]["message"]
        .as_str()
        .or(parsed["error"].as_str())
        .map(str::to_string)
        .unwrap_or_else(|| body.chars().take(200).collect());
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            format!("{name} rejected the API key ({detail}). Update it in Settings.")
        }
        StatusCode::TOO_MANY_REQUESTS => format!("{name} is rate limiting requests: {detail}"),
        _ => format!("{name} returned {status}: {detail}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_errors_read_the_provider_message() {
        let body = r#"{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}"#;
        assert_eq!(
            http_error("Claude", StatusCode::UNAUTHORIZED, body),
            "Claude rejected the API key (invalid x-api-key). Update it in Settings."
        );
        assert_eq!(
            http_error(
                "Ollama",
                StatusCode::NOT_FOUND,
                r#"{"error":"model 'x' not found"}"#
            ),
            "Ollama returned 404 Not Found: model 'x' not found"
        );
    }
}
