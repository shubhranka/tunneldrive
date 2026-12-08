//! Splits the raw PTY byte stream into command blocks.
//!
//! The bundled shell integration scripts emit:
//! - `OSC 133;C`          command is about to execute (preceded by `OSC 6973;cmd;<hex>`)
//! - `OSC 133;D;<exit>`   command finished
//! - `OSC 133;A`          prompt is ready for the next command
//! - `OSC 6973;cwd;<hex>` / `OSC 6973;path;<hex>`  shell state, hex-encoded UTF-8
//!
//! Only bytes between C and D are forwarded as output: the prompt and the
//! line editor's echo of the typed command are dropped, since the UI draws
//! its own. Alternate-screen switches are reported so the UI can hand the
//! block to a full terminal emulator.

#[derive(Debug, Clone, PartialEq)]
pub enum ParsedEvent {
    Output(String),
    CommandStart { command: Option<String> },
    CommandEnd { exit_code: i32 },
    Prompt,
    Cwd(String),
    ShellPath(String),
    AltScreen(bool),
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum State {
    Ground,
    Esc,
    Csi,
    Osc,
    OscEsc,
}

const MAX_SEQ_LEN: usize = 64 * 1024;

pub struct Parser {
    state: State,
    in_command: bool,
    pending_cmd: Option<String>,
    seq: Vec<u8>,
    out: Vec<u8>,
    utf8_tail: Vec<u8>,
    events: Vec<ParsedEvent>,
}

impl Default for Parser {
    fn default() -> Self {
        Self::new()
    }
}

impl Parser {
    pub fn new() -> Self {
        Self {
            state: State::Ground,
            in_command: false,
            pending_cmd: None,
            seq: Vec::new(),
            out: Vec::new(),
            utf8_tail: Vec::new(),
            events: Vec::new(),
        }
    }

    pub fn feed(&mut self, bytes: &[u8]) -> Vec<ParsedEvent> {
        for &b in bytes {
            self.step(b);
        }
        self.flush();
        std::mem::take(&mut self.events)
    }

    fn step(&mut self, b: u8) {
        match self.state {
            State::Ground => {
                if b == 0x1b {
                    self.state = State::Esc;
                } else {
                    self.emit(&[b]);
                }
            }
            State::Esc => match b {
                b']' => {
                    self.seq.clear();
                    self.state = State::Osc;
                }
                b'[' => {
                    self.seq.clear();
                    self.state = State::Csi;
                }
                _ => {
                    self.emit(&[0x1b, b]);
                    self.state = State::Ground;
                }
            },
            State::Csi => {
                self.seq.push(b);
                if (0x40..=0x7e).contains(&b) {
                    self.handle_csi();
                    self.state = State::Ground;
                } else if self.seq.len() > MAX_SEQ_LEN {
                    let seq = std::mem::take(&mut self.seq);
                    self.emit(b"\x1b[");
                    self.emit(&seq);
                    self.state = State::Ground;
                }
            }
            State::Osc => match b {
                0x07 => {
                    self.handle_osc();
                    self.state = State::Ground;
                }
                0x1b => self.state = State::OscEsc,
                _ if self.seq.len() < MAX_SEQ_LEN => self.seq.push(b),
                _ => {}
            },
            State::OscEsc => {
                self.handle_osc();
                if b == b'\\' {
                    self.state = State::Ground;
                } else {
                    // A bare ESC ended the OSC; it also starts the next sequence.
                    self.state = State::Esc;
                    self.step(b);
                }
            }
        }
    }

    fn emit(&mut self, bytes: &[u8]) {
        if self.in_command {
            self.out.extend_from_slice(bytes);
        }
    }

    fn push(&mut self, event: ParsedEvent) {
        self.flush();
        self.events.push(event);
    }

    fn handle_csi(&mut self) {
        if !self.in_command {
            return;
        }
        let seq = std::mem::take(&mut self.seq);
        let alt = alt_screen_switch(&seq);
        if alt == Some(true) {
            self.push(ParsedEvent::AltScreen(true));
        }
        self.emit(b"\x1b[");
        self.emit(&seq);
        if alt == Some(false) {
            self.push(ParsedEvent::AltScreen(false));
        }
    }

    fn handle_osc(&mut self) {
        let seq = std::mem::take(&mut self.seq);
        let text = String::from_utf8_lossy(&seq);
        if let Some(rest) = text.strip_prefix("133;") {
            let mut parts = rest.split(';');
            match parts.next() {
                Some("A") => {
                    if self.in_command {
                        // The shell skipped D (e.g. a hook was removed); close the block anyway.
                        self.end_command(0);
                    }
                    self.push(ParsedEvent::Prompt);
                }
                Some("C") => {
                    if self.in_command {
                        self.end_command(0);
                    }
                    let command = self.pending_cmd.take();
                    self.push(ParsedEvent::CommandStart { command });
                    self.in_command = true;
                }
                Some("D") if self.in_command => {
                    let exit_code = parts.next().and_then(|c| c.parse().ok()).unwrap_or(0);
                    self.end_command(exit_code);
                }
                _ => {}
            }
        } else if let Some(rest) = text.strip_prefix("6973;") {
            let (key, value) = rest.split_once(';').unwrap_or((rest, ""));
            let Some(value) = decode_hex(value) else {
                return;
            };
            match key {
                "cmd" => self.pending_cmd = Some(value),
                "cwd" => self.push(ParsedEvent::Cwd(value)),
                "path" => self.push(ParsedEvent::ShellPath(value)),
                _ => {}
            }
        } else if self.in_command {
            // Other OSCs (window title, hyperlinks) pass through for the emulator.
            self.emit(b"\x1b]");
            self.emit(&seq);
            self.emit(b"\x07");
        }
    }

    fn end_command(&mut self, exit_code: i32) {
        self.push(ParsedEvent::CommandEnd { exit_code });
        self.in_command = false;
        self.utf8_tail.clear();
    }

    fn flush(&mut self) {
        if self.out.is_empty() {
            return;
        }
        let mut buf = std::mem::take(&mut self.utf8_tail);
        buf.append(&mut self.out);
        let cut = incomplete_utf8_suffix(&buf);
        self.utf8_tail = buf.split_off(buf.len() - cut);
        if !buf.is_empty() {
            let data = String::from_utf8_lossy(&buf).into_owned();
            self.events.push(ParsedEvent::Output(data));
        }
    }
}

/// `Some(true)` for an alternate-screen enter, `Some(false)` for leave.
fn alt_screen_switch(seq: &[u8]) -> Option<bool> {
    let (&last, body) = seq.split_last()?;
    let enter = match last {
        b'h' => true,
        b'l' => false,
        _ => return None,
    };
    let params = body.strip_prefix(b"?")?;
    let params = std::str::from_utf8(params).ok()?;
    params
        .split(';')
        .any(|p| matches!(p, "1049" | "1047" | "47"))
        .then_some(enter)
}

/// Length of a trailing, not-yet-complete UTF-8 sequence.
fn incomplete_utf8_suffix(b: &[u8]) -> usize {
    for i in 1..=b.len().min(3) {
        let c = b[b.len() - i];
        if c & 0xc0 == 0x80 {
            continue;
        }
        let need = match c {
            0xf0.. => 4,
            0xe0.. => 3,
            0xc0.. => 2,
            _ => 1,
        };
        return if need > i { i } else { 0 };
    }
    0
}

fn decode_hex(s: &str) -> Option<String> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    let bytes = (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect::<Option<Vec<u8>>>()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::ParsedEvent::*;
    use super::*;

    fn hex(s: &str) -> String {
        s.bytes().map(|b| format!("{b:02x}")).collect()
    }

    fn run(chunks: &[&[u8]]) -> Vec<ParsedEvent> {
        let mut p = Parser::new();
        let mut events: Vec<ParsedEvent> = Vec::new();
        for c in chunks {
            for e in p.feed(c) {
                // Merge output across chunk boundaries so tests can ignore read sizes.
                match (events.last_mut(), e) {
                    (Some(Output(prev)), Output(next)) => prev.push_str(&next),
                    (_, e) => events.push(e),
                }
            }
        }
        events
    }

    #[test]
    fn splits_a_command_into_a_block() {
        let stream = format!(
            "prompt$ git status\r\n\x1b]6973;cmd;{}\x07\x1b]133;C\x07On branch main\r\n\x1b]133;D;0\x07\x1b]6973;cwd;{}\x07\x1b]133;A\x07prompt$ ",
            hex("git status"),
            hex("/tmp/a b"),
        );
        assert_eq!(
            run(&[stream.as_bytes()]),
            vec![
                CommandStart {
                    command: Some("git status".into())
                },
                Output("On branch main\r\n".into()),
                CommandEnd { exit_code: 0 },
                Cwd("/tmp/a b".into()),
                Prompt,
            ]
        );
    }

    #[test]
    fn reports_exit_codes_and_handles_st_terminator() {
        let stream = b"\x1b]133;C\x1b\\boom\x1b]133;D;127\x1b\\";
        assert_eq!(
            run(&[stream]),
            vec![
                CommandStart { command: None },
                Output("boom".into()),
                CommandEnd { exit_code: 127 },
            ]
        );
    }

    #[test]
    fn survives_sequences_and_utf8_split_across_reads() {
        let stream = "\x1b]133;C\x07\x1b[31mé✓\x1b[0m\x1b]133;D;1\x07".as_bytes();
        // Split at every possible byte boundary.
        for i in 1..stream.len() {
            let (a, b) = stream.split_at(i);
            assert_eq!(
                run(&[a, b]),
                vec![
                    CommandStart { command: None },
                    Output("\x1b[31mé✓\x1b[0m".into()),
                    CommandEnd { exit_code: 1 },
                ],
                "split at {i}"
            );
        }
    }

    #[test]
    fn detects_alternate_screen() {
        let stream = b"\x1b]133;C\x07\x1b[?1049h\x1b[Hvim\x1b[?1049lbye\x1b]133;D;0\x07";
        assert_eq!(
            run(&[stream]),
            vec![
                CommandStart { command: None },
                AltScreen(true),
                Output("\x1b[?1049h\x1b[Hvim\x1b[?1049l".into()),
                AltScreen(false),
                Output("bye".into()),
                CommandEnd { exit_code: 0 },
            ]
        );
    }

    #[test]
    fn drops_output_outside_commands_and_passes_other_osc() {
        let stream = b"\x1b[1mprompt\x1b]0;title\x07\x1b]133;C\x07\x1b]0;vim\x07x";
        assert_eq!(
            run(&[stream]),
            vec![
                CommandStart { command: None },
                Output("\x1b]0;vim\x07x".into())
            ]
        );
    }

    #[test]
    fn ignores_end_without_start_and_reports_path() {
        let stream = format!(
            "\x1b]133;D;0\x07\x1b]6973;path;{}\x07",
            hex("/usr/bin:/bin")
        );
        assert_eq!(
            run(&[stream.as_bytes()]),
            vec![ShellPath("/usr/bin:/bin".into())]
        );
    }

    #[test]
    fn rejects_bad_hex() {
        assert_eq!(decode_hex("6"), None);
        assert_eq!(decode_hex("zz"), None);
        assert_eq!(decode_hex("C3A9").as_deref(), Some("é"));
    }
}
