//! OpenAI, or any server speaking its Chat Completions API.

use super::sse::Sse;
use super::{AiProvider, ChatRequest, Chunk, Decoder};
use reqwest::{Client, RequestBuilder};
use serde_json::{Value, json};

pub struct OpenAi {
    pub base_url: String,
    /// Local servers often take no key.
    pub api_key: Option<String>,
}

impl AiProvider for OpenAi {
    fn name(&self) -> &'static str {
        if self.base_url.contains("api.openai.com") {
            "OpenAI"
        } else {
            "OpenAI-compatible server"
        }
    }

    fn request(&self, client: &Client, req: &ChatRequest) -> RequestBuilder {
        let mut messages = vec![json!({ "role": "system", "content": req.system })];
        messages.extend(req.messages.iter().map(|m| json!(m)));
        let mut body = json!({ "model": req.model, "stream": true, "messages": messages });
        if req.json {
            body["response_format"] = json!({ "type": "json_object" });
        }
        let builder = client.post(format!("{}/chat/completions", self.base_url));
        match &self.api_key {
            Some(key) => builder.bearer_auth(key),
            None => builder,
        }
        .json(&body)
    }

    fn decoder(&self) -> Box<dyn Decoder> {
        Box::new(OpenAiDecoder::default())
    }
}

#[derive(Default)]
pub struct OpenAiDecoder {
    sse: Sse,
}

impl Decoder for OpenAiDecoder {
    fn feed(&mut self, chunk: &[u8]) -> Vec<Chunk> {
        let mut out = Vec::new();
        for event in self.sse.feed(chunk) {
            if event.data == "[DONE]" {
                out.push(Chunk::Done);
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&event.data) else {
                continue;
            };
            if let Some(message) = v["error"]["message"].as_str() {
                out.push(Chunk::Error(message.to_string()));
                continue;
            }
            let choice = &v["choices"][0];
            if let Some(text) = choice["delta"]["content"].as_str() {
                out.push(Chunk::Text(text.to_string()));
            }
            if choice["finish_reason"] == "content_filter" {
                out.push(Chunk::Refused(
                    "OpenAI's content filter stopped this answer.".into(),
                ));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streams_deltas_until_done() {
        let chunks = OpenAiDecoder::default().feed(
            concat!(
                "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"ls -la\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
                "data: [DONE]\n\n",
            )
            .as_bytes(),
        );
        assert_eq!(chunks, vec![Chunk::Text("ls -la".into()), Chunk::Done]);
    }

    #[test]
    fn reports_errors() {
        let chunks = OpenAiDecoder::default()
            .feed(b"data: {\"error\":{\"message\":\"model not found\"}}\n\n");
        assert_eq!(chunks, vec![Chunk::Error("model not found".into())]);
    }
}
