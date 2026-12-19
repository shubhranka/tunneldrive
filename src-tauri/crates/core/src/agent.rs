//! Agent tasks: the model works toward a goal one step at a time. Each step is
//! a command to run or file edits, which the user approves in the app, or the
//! final summary.

use crate::fix::{self, Edit};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Action {
    Run {
        command: String,
    },
    /// `note` says why the edits can't be applied; they are empty then.
    Edit {
        edits: Vec<Edit>,
        note: Option<String>,
    },
    Done {
        summary: String,
    },
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Step {
    pub thought: String,
    pub action: Action,
}

#[derive(Deserialize)]
struct RawStep {
    #[serde(default)]
    thought: String,
    action: String,
    #[serde(default)]
    command: Option<String>,
    #[serde(default)]
    edits: Vec<Edit>,
    #[serde(default)]
    summary: Option<String>,
}

/// Reads the model's JSON step, tolerating code fences or text around it.
pub fn parse(text: &str) -> Result<Step, String> {
    let (Some(start), Some(end)) = (text.find('{'), text.rfind('}')) else {
        return Err("The model didn't return a step.".into());
    };
    let raw: RawStep = serde_json::from_str(&text[start..=end.max(start)])
        .map_err(|e| format!("The model's step couldn't be read: {e}"))?;
    let trimmed = |s: Option<String>| s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let action = match raw.action.trim() {
        "run" => Action::Run {
            command: trimmed(raw.command).ok_or("The model's step has no command.")?,
        },
        "edit" if !raw.edits.is_empty() => Action::Edit {
            edits: raw.edits,
            note: None,
        },
        "edit" => return Err("The model's step has no edits.".into()),
        "done" => Action::Done {
            summary: trimmed(raw.summary).unwrap_or_else(|| "Done.".into()),
        },
        other => return Err(format!("The model asked for an unknown action: {other}")),
    };
    Ok(Step {
        thought: raw.thought.trim().to_string(),
        action,
    })
}

/// Empties edits that can't be applied, with the reason, so the model can try again.
pub fn validate(mut step: Step, cwd: &Path) -> Step {
    if let Action::Edit { edits, note } = &mut step.action
        && let Err(e) = fix::check(cwd, edits)
    {
        edits.clear();
        *note = Some(e);
    }
    step
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_each_action() {
        let run = parse("```json\n{\"thought\": \"Look first\", \"action\": \"run\", \"command\": \" ls -la \"}\n```")
            .unwrap();
        assert_eq!(run.thought, "Look first");
        assert_eq!(
            run.action,
            Action::Run {
                command: "ls -la".into()
            }
        );
        let done = parse(r#"{"action": "done", "summary": "All tests pass."}"#).unwrap();
        assert_eq!(
            done.action,
            Action::Done {
                summary: "All tests pass.".into()
            }
        );
        let edit =
            parse(r#"{"action": "edit", "edits": [{"path": "a.txt", "old": "", "new": "hi"}]}"#)
                .unwrap();
        assert!(matches!(edit.action, Action::Edit { ref edits, .. } if edits.len() == 1));
    }

    #[test]
    fn rejects_incomplete_steps() {
        assert!(parse("I will run ls").is_err());
        assert!(parse(r#"{"action": "run", "command": "  "}"#).is_err());
        assert!(parse(r#"{"action": "edit", "edits": []}"#).is_err());
        assert!(parse(r#"{"action": "delete"}"#).is_err());
    }

    #[test]
    fn empties_edits_that_dont_apply() {
        let dir = std::env::temp_dir().join(format!("td-agent-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), "hello\n").unwrap();
        let step = |old: &str| Step {
            thought: String::new(),
            action: Action::Edit {
                edits: vec![Edit {
                    path: "a.txt".into(),
                    old: old.into(),
                    new: "bye".into(),
                }],
                note: None,
            },
        };
        assert_eq!(validate(step("hello"), &dir), step("hello"));
        let Action::Edit { edits, note } = validate(step("nope"), &dir).action else {
            panic!("still an edit");
        };
        assert!(edits.is_empty() && note.is_some());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
