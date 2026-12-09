//! Local models through Ollama's chat API (newline-delimited JSON).

use super::sse::Lines;
use super::{AiProvider, ChatRequest, Chunk, Decoder};
use reqwest::{Client, RequestBuilder};
use serde_json::{Value, json};

pub struct Ollama {
    pub base_url: String,
}

impl AiProvider for Ollama {
    fn name(&self) -> &'static str {
        "Ollama"
    }

    fn request(&self, client: &Client, req: &ChatRequest) -> RequestBuilder {
        let mut messages = vec![json!({ "role": "system", "content": req.system })];
        messages.extend(req.messages.iter().map(|m| json!(m)));
        let mut body = json!({ "model": req.model, "stream": true, "messages": messages });
        if req.json {
            body["format"] = json!("json");
        }
        client
            .post(format!("{}/api/chat", self.base_url))
            .json(&body)
    }

    fn decoder(&self) -> Box<dyn Decoder> {
        Box::new(OllamaDecoder::default())
    }

    fn connect_error(&self, _error: &reqwest::Error) -> String {
        format!(
            "Couldn't reach Ollama at {}. Is it running? Start it with `ollama serve`.",
            self.base_url
        )
    }
}

#[derive(Default)]
pub struct OllamaDecoder {
    lines: Lines,
}

impl Decoder for OllamaDecoder {
    fn feed(&mut self, chunk: &[u8]) -> Vec<Chunk> {
        let mut out = Vec::new();
        for line in self.lines.feed(chunk) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(message) = v["error"].as_str() {
                out.push(Chunk::Error(message.to_string()));
                continue;
            }
            if let Some(text) = v["message"]["content"].as_str().filter(|t| !t.is_empty()) {
                out.push(Chunk::Text(text.to_string()));
            }
            if v["done"] == true {
                out.push(Chunk::Done);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streams_lines_until_done() {
        let mut decoder = OllamaDecoder::default();
        let mut chunks = decoder.feed(
            b"{\"message\":{\"role\":\"assistant\",\"content\":\"Use \"},\"done\":false}\n{\"mess",
        );
        chunks.extend(decoder.feed(
            b"age\":{\"content\":\"lsof\"},\"done\":false}\n{\"message\":{\"content\":\"\"},\"done\":true}\n",
        ));
        assert_eq!(
            chunks,
            vec![
                Chunk::Text("Use ".into()),
                Chunk::Text("lsof".into()),
                Chunk::Done
            ]
        );
    }

    #[test]
    fn reports_errors() {
        let chunks = OllamaDecoder::default().feed(b"{\"error\":\"model 'x' not found\"}\n");
        assert_eq!(chunks, vec![Chunk::Error("model 'x' not found".into())]);
    }
}
