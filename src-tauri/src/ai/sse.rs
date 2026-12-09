//! Incremental decoders for streamed HTTP bodies: Server-Sent Events (Claude,
//! OpenAI) and newline-delimited JSON (Ollama). Chunks may split anywhere.

#[derive(Debug, Default)]
pub struct Lines {
    buf: Vec<u8>,
}

impl Lines {
    /// Returns every complete line in `chunk`, without the line ending.
    pub fn feed(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(chunk);
        let mut lines = Vec::new();
        while let Some(i) = self.buf.iter().position(|&b| b == b'\n') {
            let mut line: Vec<u8> = self.buf.drain(..=i).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            lines.push(String::from_utf8_lossy(&line).into_owned());
        }
        lines
    }
}

#[derive(Debug, PartialEq)]
pub struct SseEvent {
    pub event: Option<String>,
    pub data: String,
}

#[derive(Debug, Default)]
pub struct Sse {
    lines: Lines,
    event: Option<String>,
    data: Vec<String>,
}

impl Sse {
    pub fn feed(&mut self, chunk: &[u8]) -> Vec<SseEvent> {
        let mut events = Vec::new();
        for line in self.lines.feed(chunk) {
            if line.is_empty() {
                if !self.data.is_empty() {
                    events.push(SseEvent {
                        event: self.event.take(),
                        data: self.data.join("\n"),
                    });
                }
                self.event = None;
                self.data.clear();
                continue;
            }
            let (field, value) = line.split_once(':').unwrap_or((&line, ""));
            let value = value.strip_prefix(' ').unwrap_or(value);
            match field {
                "event" => self.event = Some(value.to_string()),
                "data" => self.data.push(value.to_string()),
                _ => {} // comments (": ping"), id, retry
            }
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_survive_split_chunks_and_crlf() {
        let mut lines = Lines::default();
        assert!(lines.feed(b"{\"a\":").is_empty());
        assert_eq!(lines.feed(b"1}\r\n{\"b\""), vec!["{\"a\":1}"]);
        assert_eq!(lines.feed(b":2}\n"), vec!["{\"b\":2}"]);
    }

    #[test]
    fn sse_events_dispatch_on_blank_line() {
        let mut sse = Sse::default();
        let events = sse.feed(b": ping\n\nevent: message_start\ndata: {\"x\":1}\n\ndata: a\nda");
        assert_eq!(
            events,
            vec![SseEvent {
                event: Some("message_start".into()),
                data: "{\"x\":1}".into()
            }]
        );
        assert_eq!(
            sse.feed(b"ta: b\n\n"),
            vec![SseEvent {
                event: None,
                data: "a\nb".into()
            }]
        );
    }
}
