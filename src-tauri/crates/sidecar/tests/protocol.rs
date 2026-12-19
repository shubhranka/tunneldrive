//! Drives the real sidecar binary over stdio.

use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(15);

struct Sidecar {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<Value>,
    dir: PathBuf,
    next_id: u64,
}

impl Sidecar {
    fn start(name: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("tunneldrive-sidecar-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut child = Command::new(env!("CARGO_BIN_EXE_tunneldrive-sidecar"))
            .arg("--data-dir")
            .arg(dir.join("data"))
            .arg("--cache-dir")
            .arg(dir.join("cache"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("start sidecar");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                let _ = tx.send(serde_json::from_str(&line).expect("stdout line is JSON"));
            }
        });
        let sidecar = Self {
            child,
            stdin: Some(stdin),
            lines,
            dir,
            next_id: 1,
        };
        let ready = sidecar.recv();
        assert_eq!(ready["ready"]["protocol"], 1, "{ready}");
        sidecar
    }

    fn recv(&self) -> Value {
        self.lines.recv_timeout(TIMEOUT).expect("sidecar replied")
    }

    fn send(&mut self, message: Value) {
        writeln!(self.stdin.as_mut().unwrap(), "{message}").unwrap();
    }

    /// Sends a command and returns its reply, skipping channel events.
    fn call(&mut self, cmd: &str, args: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        self.send(json!({ "id": id, "cmd": cmd, "args": args }));
        loop {
            let message = self.recv();
            if message["id"] == id {
                return message;
            }
        }
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn stores_and_returns_history() {
    let mut sidecar = Sidecar::start("history");
    for command in ["ls", "git status"] {
        let reply = sidecar.call("history_add", json!({ "command": command }));
        assert_eq!(reply["ok"], Value::Null, "{reply}");
    }
    let reply = sidecar.call("history_load", json!({ "limit": 10 }));
    assert_eq!(reply["ok"], json!(["ls", "git status"]));
}

#[test]
fn answers_slow_commands_too() {
    let mut sidecar = Sidecar::start("async");
    let reply = sidecar.call("fix_undo", json!({ "backup": "missing" }));
    assert!(reply["error"].is_string(), "{reply}");
}

#[test]
fn reports_bad_requests() {
    let mut sidecar = Sidecar::start("errors");
    let reply = sidecar.call("format_disk", json!({}));
    assert_eq!(reply["error"], "unknown command format_disk");

    let reply = sidecar.call("history_load", json!({ "count": 5 }));
    assert!(
        reply["error"]
            .as_str()
            .unwrap()
            .starts_with("bad arguments"),
        "{reply}"
    );

    let reply = sidecar.call("ai_cancel", json!({ "id": "x" }));
    assert_eq!(reply["ok"], Value::Null);
    let reply = sidecar.call("ai_ask", json!({ "request": {} }));
    assert!(reply["error"].is_string(), "{reply}");

    sidecar.send(json!({ "id": 99, "args": {} }));
    let reply = sidecar.recv();
    assert_eq!(reply["id"], 99);
    assert!(
        reply["error"].as_str().unwrap().starts_with("bad request"),
        "{reply}"
    );

    let workflow = json!({ "workflow": { "id": "w", "name": " ", "commands": [] } });
    let reply = sidecar.call("workflow_save", workflow);
    assert_eq!(
        reply["error"],
        "A workflow needs a name and at least one command"
    );
}

#[test]
fn exits_when_stdin_closes() {
    let mut sidecar = Sidecar::start("exit");
    sidecar.stdin = None;
    let status = sidecar.child.wait().unwrap();
    assert!(status.success());
}

/// Runs the user's real shell, like the `--ignored` tests in core.
#[test]
#[ignore]
fn runs_a_command_in_a_shell() {
    let mut sidecar = Sidecar::start("pty");
    let args = json!({ "sessionId": "t", "cols": 80, "rows": 24, "cwd": null });
    sidecar.send(json!({ "id": 1, "cmd": "pty_spawn", "args": args, "channel": 7 }));

    let mut events = Vec::new();
    let mut wrote = false;
    loop {
        let message = sidecar.recv();
        if message["id"].is_u64() {
            assert!(message.get("error").is_none(), "{message}");
            continue;
        }
        assert_eq!(message["channel"], 7, "{message}");
        for event in message["event"].as_array().unwrap() {
            if event["type"] == "prompt" && !wrote {
                let input = json!({ "sessionId": "t", "data": "echo sidecar-ok\n" });
                sidecar.send(json!({ "id": 2, "cmd": "pty_write", "args": input }));
                wrote = true;
            }
            events.push(event.clone());
        }
        if events.iter().any(|e| e["type"] == "commandEnd") {
            break;
        }
    }
    let output: String = events
        .iter()
        .filter(|e| e["type"] == "output")
        .filter_map(|e| e["data"].as_str())
        .collect();
    assert!(output.contains("sidecar-ok"), "{output:?}");
    assert!(
        events
            .iter()
            .any(|e| e["type"] == "commandEnd" && e["exitCode"] == 0)
    );
}
