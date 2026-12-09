//! Local SQLite database: command history, saved AI answers, workflows, open
//! tabs and settings.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use tauri::State;

/// Older history rows are dropped past this many.
const HISTORY_LIMIT: i64 = 10_000;

const MIGRATIONS: &[&str] = &[
    "
    CREATE TABLE history (
        id INTEGER PRIMARY KEY,
        command TEXT NOT NULL,
        ran_at INTEGER NOT NULL
    );
    CREATE TABLE asks (
        id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        context_label TEXT,
        model TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX asks_created ON asks (created_at);
    CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
",
    "
    CREATE TABLE workflows (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        commands TEXT NOT NULL,
        updated_at INTEGER NOT NULL
    );
",
];

/// Settings key holding the open tabs, restored on the next launch.
const TABS_KEY: &str = "tabs";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub id: String,
    pub question: String,
    pub answer: String,
    pub context_label: Option<String>,
    pub model: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AskSummary {
    pub id: String,
    pub question: String,
}

/// A named sequence of commands; `{{name}}` placeholders are filled in when it runs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Workflow {
    pub id: String,
    pub name: String,
    pub commands: Vec<String>,
}

pub struct Store {
    conn: Mutex<Connection>,
}

type Result<T> = rusqlite::Result<T>;

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        Self::init(Connection::open(path)?)
    }

    #[cfg(test)]
    pub fn in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(version as usize) {
            conn.execute_batch(sql)?;
            conn.pragma_update(None, "user_version", i as i64 + 1)?;
        }
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn history_add(&self, command: &str, now: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO history (command, ran_at) VALUES (?1, ?2)",
            params![command, now],
        )?;
        conn.execute(
            "DELETE FROM history WHERE id <= (SELECT MAX(id) FROM history) - ?1",
            params![HISTORY_LIMIT],
        )?;
        Ok(())
    }

    /// The most recent commands, oldest first, without consecutive repeats.
    pub fn history_recent(&self, limit: usize) -> Result<Vec<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT command FROM history ORDER BY id DESC LIMIT ?1")?;
        let mut commands: Vec<String> = stmt
            .query_map(params![limit as i64], |r| r.get(0))?
            .collect::<Result<_>>()?;
        commands.reverse();
        commands.dedup();
        Ok(commands)
    }

    pub fn ask_save(&self, ask: &Ask) -> Result<()> {
        self.conn.lock().unwrap().execute(
            "INSERT OR REPLACE INTO asks (id, question, answer, context_label, model, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                ask.id,
                ask.question,
                ask.answer,
                ask.context_label,
                ask.model,
                ask.created_at
            ],
        )?;
        Ok(())
    }

    /// Newest first.
    pub fn asks_recent(&self, limit: usize) -> Result<Vec<AskSummary>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt =
            conn.prepare("SELECT id, question FROM asks ORDER BY created_at DESC LIMIT ?1")?;
        stmt.query_map(params![limit as i64], |r| {
            Ok(AskSummary {
                id: r.get(0)?,
                question: r.get(1)?,
            })
        })?
        .collect()
    }

    pub fn ask_get(&self, id: &str) -> Result<Option<Ask>> {
        self.conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT id, question, answer, context_label, model, created_at FROM asks WHERE id = ?1",
                params![id],
                |r| {
                    Ok(Ask {
                        id: r.get(0)?,
                        question: r.get(1)?,
                        answer: r.get(2)?,
                        context_label: r.get(3)?,
                        model: r.get(4)?,
                        created_at: r.get(5)?,
                    })
                },
            )
            .optional()
    }

    pub fn ask_delete(&self, id: &str) -> Result<()> {
        self.conn
            .lock()
            .unwrap()
            .execute("DELETE FROM asks WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn asks_clear(&self) -> Result<()> {
        self.conn.lock().unwrap().execute("DELETE FROM asks", [])?;
        Ok(())
    }

    /// Sorted by name.
    pub fn workflows(&self) -> Result<Vec<Workflow>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt =
            conn.prepare("SELECT id, name, commands FROM workflows ORDER BY name COLLATE NOCASE")?;
        stmt.query_map([], |r| {
            let commands: String = r.get(2)?;
            Ok(Workflow {
                id: r.get(0)?,
                name: r.get(1)?,
                commands: serde_json::from_str(&commands).unwrap_or_default(),
            })
        })?
        .collect()
    }

    pub fn workflow_save(&self, workflow: &Workflow, now: i64) -> Result<()> {
        let commands = serde_json::to_string(&workflow.commands).expect("strings serialize");
        self.conn.lock().unwrap().execute(
            "INSERT OR REPLACE INTO workflows (id, name, commands, updated_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![workflow.id, workflow.name, commands, now],
        )?;
        Ok(())
    }

    pub fn workflow_delete(&self, id: &str) -> Result<()> {
        self.conn
            .lock()
            .unwrap()
            .execute("DELETE FROM workflows WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn setting(&self, key: &str) -> Result<Option<String>> {
        self.conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.conn.lock().unwrap().execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
            params![key, value],
        )?;
        Ok(())
    }
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn err(e: rusqlite::Error) -> String {
    e.to_string()
}

#[tauri::command]
pub fn history_load(store: State<Store>, limit: usize) -> std::result::Result<Vec<String>, String> {
    store.history_recent(limit).map_err(err)
}

#[tauri::command]
pub fn history_add(store: State<Store>, command: String) -> std::result::Result<(), String> {
    store.history_add(&command, now_ms()).map_err(err)
}

#[tauri::command]
pub fn asks_recent(
    store: State<Store>,
    limit: usize,
) -> std::result::Result<Vec<AskSummary>, String> {
    store.asks_recent(limit).map_err(err)
}

#[tauri::command]
pub fn ask_get(store: State<Store>, id: String) -> std::result::Result<Option<Ask>, String> {
    store.ask_get(&id).map_err(err)
}

#[tauri::command]
pub fn ask_delete(store: State<Store>, id: String) -> std::result::Result<(), String> {
    store.ask_delete(&id).map_err(err)
}

#[tauri::command]
pub fn asks_clear(store: State<Store>) -> std::result::Result<(), String> {
    store.asks_clear().map_err(err)
}

#[tauri::command]
pub fn workflows_list(store: State<Store>) -> std::result::Result<Vec<Workflow>, String> {
    store.workflows().map_err(err)
}

#[tauri::command]
pub fn workflow_save(store: State<Store>, workflow: Workflow) -> std::result::Result<(), String> {
    if workflow.name.trim().is_empty() || workflow.commands.is_empty() {
        return Err("A workflow needs a name and at least one command".into());
    }
    store.workflow_save(&workflow, now_ms()).map_err(err)
}

#[tauri::command]
pub fn workflow_delete(store: State<Store>, id: String) -> std::result::Result<(), String> {
    store.workflow_delete(&id).map_err(err)
}

/// The open tabs as the frontend saved them (JSON), or null on first launch.
#[tauri::command]
pub fn tabs_load(store: State<Store>) -> std::result::Result<Option<serde_json::Value>, String> {
    let saved = store.setting(TABS_KEY).map_err(err)?;
    Ok(saved.and_then(|s| serde_json::from_str(&s).ok()))
}

#[tauri::command]
pub fn tabs_save(store: State<Store>, tabs: serde_json::Value) -> std::result::Result<(), String> {
    store.set_setting(TABS_KEY, &tabs.to_string()).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_keeps_order_and_drops_repeats() {
        let store = Store::in_memory().unwrap();
        for (i, c) in ["ls", "ls", "git status", "ls"].iter().enumerate() {
            store.history_add(c, i as i64).unwrap();
        }
        assert_eq!(
            store.history_recent(10).unwrap(),
            vec!["ls", "git status", "ls"]
        );
        assert_eq!(store.history_recent(1).unwrap(), vec!["ls"]);
    }

    #[test]
    fn asks_round_trip_newest_first() {
        let store = Store::in_memory().unwrap();
        let ask = |id: &str, at: i64| Ask {
            id: id.into(),
            question: format!("q{id}"),
            answer: "a".into(),
            context_label: Some("npm test".into()),
            model: "claude-opus-5-5".into(),
            created_at: at,
        };
        store.ask_save(&ask("1", 10)).unwrap();
        store.ask_save(&ask("2", 20)).unwrap();
        let recent = store.asks_recent(5).unwrap();
        assert_eq!(recent[0].id, "2");
        assert_eq!(store.ask_get("1").unwrap(), Some(ask("1", 10)));
        assert_eq!(store.ask_get("nope").unwrap(), None);
        store.ask_delete("2").unwrap();
        assert_eq!(store.asks_recent(5).unwrap().len(), 1);
        store.asks_clear().unwrap();
        assert!(store.asks_recent(5).unwrap().is_empty());
    }

    #[test]
    fn workflows_round_trip_sorted_by_name() {
        let store = Store::in_memory().unwrap();
        let flow = |id: &str, name: &str| Workflow {
            id: id.into(),
            name: name.into(),
            commands: vec!["echo {{env}}".into(), "ls".into()],
        };
        store.workflow_save(&flow("1", "tail logs"), 1).unwrap();
        store.workflow_save(&flow("2", "Deploy"), 2).unwrap();
        assert_eq!(
            store.workflows().unwrap(),
            vec![flow("2", "Deploy"), flow("1", "tail logs")]
        );
        store.workflow_save(&flow("1", "Tail logs"), 3).unwrap();
        store.workflow_delete("2").unwrap();
        assert_eq!(store.workflows().unwrap(), vec![flow("1", "Tail logs")]);
    }

    #[test]
    fn settings_round_trip() {
        let store = Store::in_memory().unwrap();
        assert_eq!(store.setting("ai").unwrap(), None);
        store.set_setting("ai", "{}").unwrap();
        store.set_setting("ai", "{\"x\":1}").unwrap();
        assert_eq!(store.setting("ai").unwrap().as_deref(), Some("{\"x\":1}"));
    }
}
