//! Claude through the Messages API (raw HTTP; there is no official Rust SDK).

use super::sse::Sse;
use super::{AiProvider, ChatRequest, Chunk, Decoder};
use reqwest::{Client, RequestBuilder};
use serde_json::{Value, json};

pub(super) const API_VERSION: &str = "2026-10-21";
/// Streaming, so a generous cap doesn't risk HTTP timeouts.
const MAX_TOKENS: u32 = 64000;
/// Models that accept server-side refusal fallbacks (`fallbacks: "default"`).
const FALLBACK_MODELS: &[&str] = &[
    "claude-fable-5-1",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-sonnet-5-5",
];

pub struct Claude {
    pub base_url: String,
    pub api_key: String,
}

impl AiProvider for Claude {
    fn name(&self) -> &'static str {
        "Claude"
    }

    fn request(&self, client: &Client, req: &ChatRequest) -> RequestBuilder {
        let mut body = json!({
            "model": req.model,
            "max_tokens": MAX_TOKENS,
            "stream": true,
            "system": req.system,
            "messages": req.messages,
        });
        let mut builder = client
            .post(format!("{}/v1/messages", self.base_url))
            .header("x-api-key", &self.api_key)
            .header("anthropic-version", API_VERSION);
        if FALLBACK_MODELS.contains(&req.model) {
            // A declined request is retried on Anthropic's recommended model.
            body["fallbacks"] = json!("default");
            builder = builder.header("anthropic-beta", "server-side-fallback-2026-07-01");
        }
        builder.json(&body)
    }

    fn decoder(&self) -> Box<dyn Decoder> {
        Box::new(ClaudeDecoder::default())
    }
}

#[derive(Default)]
pub struct ClaudeDecoder {
    sse: Sse,
}

impl Decoder for ClaudeDecoder {
    fn feed(&mut self, chunk: &[u8]) -> Vec<Chunk> {
        let mut out = Vec::new();
        for event in self.sse.feed(chunk) {
            let Ok(v) = serde_json::from_str::<Value>(&event.data) else {
                continue;
            };
            match v["type"].as_str() {
                Some("content_block_delta") if v["delta"]["type"] == "text_delta" => {
                    if let Some(text) = v["delta"]["text"].as_str() {
                        out.push(Chunk::Text(text.to_string()));
                    }
                }
                Some("message_delta") if v["delta"]["stop_reason"] == "refusal" => {
                    out.push(Chunk::Refused(
                        "Claude declined to answer this request.".into(),
                    ));
                }
                Some("message_stop") => out.push(Chunk::Done),
                Some("error") => out.push(Chunk::Error(
                    v["error"]["message"]
                        .as_str()
                        .unwrap_or("Claude returned an error.")
                        .to_string(),
                )),
                _ => {} // message_start, ping, thinking and fallback blocks
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(input: &str) -> Vec<Chunk> {
        ClaudeDecoder::default().feed(input.as_bytes())
    }

    #[test]
    fn streams_text_and_finishes() {
        let chunks = feed(concat!(
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{}}\n\n",
            "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"Hel\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"lo\"}}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
        ));
        assert_eq!(
            chunks,
            vec![
                Chunk::Text("Hel".into()),
                Chunk::Text("lo".into()),
                Chunk::Done
            ]
        );
    }

    #[test]
    fn reports_refusals_and_errors() {
        let chunks = feed(concat!(
            "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"refusal\"}}\n\n",
            "data: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}}\n\n",
        ));
        assert!(matches!(chunks[0], Chunk::Refused(_)));
        assert_eq!(chunks[1], Chunk::Error("Overloaded".into()));
    }

    #[test]
    fn opts_into_fallbacks_only_for_models_that_take_them() {
        let client = Client::new();
        let claude = Claude {
            base_url: "https://api.anthropic.com".into(),
            api_key: "test".into(),
        };
        let body = |model: &str| {
            let req = ChatRequest {
                json: false,
                model,
                system: "s",
                messages: &[],
            };
            let built = claude.request(&client, &req).build().unwrap();
            let bytes = built.body().unwrap().as_bytes().unwrap().to_vec();
            (
                serde_json::from_slice::<Value>(&bytes).unwrap(),
                built.headers().get("anthropic-beta").cloned(),
            )
        };
        let (opus, beta) = body("claude-opus-5-5");
        assert_eq!(opus["fallbacks"], "default");
        assert_eq!(beta.unwrap(), "server-side-fallback-2026-07-01");
        let (haiku, beta) = body("claude-haiku-5-5");
        assert!(haiku.get("fallbacks").is_none() && beta.is_none());
    }
}
