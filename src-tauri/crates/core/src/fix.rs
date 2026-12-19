//! Suggested fixes for failed commands: which files to show the model, how to
//! read its answer, and applying the edits (inside the command's directory,
//! with a backup).

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

const MAX_FILES: usize = 5;
const MAX_FILE_BYTES: u64 = 100 * 1024;
const MAX_TOTAL_BYTES: usize = 60 * 1024;
const MAX_EDIT_BYTES: u64 = 1024 * 1024;
const KEEP_BACKUPS: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Edit {
    pub path: String,
    /// Exact text to replace; empty creates a new file.
    pub old: String,
    pub new: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Fix {
    pub explanation: String,
    pub edits: Vec<Edit>,
    /// What to run after applying the edits.
    pub command: Option<String>,
    /// Set when suggested edits had to be dropped.
    pub note: Option<String>,
}

#[derive(Deserialize)]
struct RawFix {
    explanation: String,
    #[serde(default)]
    edits: Vec<Edit>,
    #[serde(default)]
    command: Option<String>,
}

/// Reads the model's JSON answer, tolerating code fences or text around it.
pub fn parse(text: &str) -> Result<Fix, String> {
    let (Some(start), Some(end)) = (text.find('{'), text.rfind('}')) else {
        return Err("The model didn't return a fix.".into());
    };
    let raw: RawFix = serde_json::from_str(&text[start..=end.max(start)])
        .map_err(|e| format!("The model's fix couldn't be read: {e}"))?;
    Ok(Fix {
        explanation: raw.explanation.trim().to_string(),
        edits: raw.edits,
        command: raw
            .command
            .map(|c| c.trim().to_string())
            .filter(|c| !c.is_empty()),
        note: None,
    })
}

/// Checks that every edit applies, without writing anything.
pub fn check(cwd: &Path, edits: &[Edit]) -> Result<(), String> {
    plan(cwd, edits).map(|_| ())
}

/// Drops the edits when any of them can't be applied, so a fix is never half applied.
pub fn validate(mut fix: Fix, cwd: &Path) -> Fix {
    if let Err(e) = check(cwd, &fix.edits) {
        fix.edits.clear();
        fix.note = Some(format!(
            "The suggested edit can't be applied automatically: {e}"
        ));
    }
    fix
}

// --- Files the error mentions -------------------------------------------------

fn is_noise(path: &Path) -> bool {
    path.components().any(|c| {
        matches!(
            c.as_os_str().to_str(),
            Some("node_modules" | ".git" | "target" | "dist")
        )
    })
}

/// Strips quotes, punctuation and a `:line:col` suffix from a token.
fn clean_token(token: &str) -> &str {
    let mut t = token.trim_matches(|c: char| "\"'`()[]<>{},;".contains(c));
    t = t.trim_end_matches(['.', ':']);
    // file.ts:12:5 → file.ts
    while let Some((head, tail)) = t.rsplit_once(':') {
        if !tail.is_empty() && tail.chars().all(|c| c.is_ascii_digit()) {
            t = head;
        } else {
            break;
        }
    }
    t
}

/// Existing files under `cwd` mentioned in `text`, in order of first mention.
pub fn referenced_files(text: &str, cwd: &Path) -> Vec<PathBuf> {
    let Ok(root) = cwd.canonicalize() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    for token in text.split(|c: char| c.is_whitespace() || "\"'`()[]<>,;".contains(c)) {
        let token = clean_token(token);
        if token.len() < 3
            || token.starts_with('-')
            || token.contains("://")
            || !(token.contains('/') || token.contains('.'))
        {
            continue;
        }
        let Ok(path) = root.join(token).canonicalize() else {
            continue;
        };
        if path.starts_with(&root)
            && path.is_file()
            && !is_noise(&path)
            && seen.insert(path.clone())
        {
            files.push(path);
            if files.len() == MAX_FILES {
                break;
            }
        }
    }
    files
}

/// The contents of the referenced files, formatted for the prompt.
pub fn file_context(text: &str, cwd: &Path) -> String {
    let Ok(root) = cwd.canonicalize() else {
        return String::new();
    };
    let mut out = String::new();
    for path in referenced_files(text, cwd) {
        if fs::metadata(&path).map_or(true, |m| m.len() > MAX_FILE_BYTES) {
            continue;
        }
        let Ok(contents) = fs::read_to_string(&path) else {
            continue; // not text
        };
        if out.len() + contents.len() > MAX_TOTAL_BYTES {
            break;
        }
        let rel = path.strip_prefix(&root).unwrap_or(&path);
        out.push_str(&format!(
            "<file path=\"{}\">\n{contents}\n</file>\n",
            rel.display()
        ));
    }
    out
}

// --- Applying edits -------------------------------------------------------------

/// Resolves an edit's path, refusing anything outside `root` or inside `.git`.
fn resolve(root: &Path, path: &str) -> Result<PathBuf, String> {
    let rel = Path::new(path);
    if path.is_empty() || rel.components().any(|c| c.as_os_str() == ".git") {
        return Err(format!("{path} isn't a file that can be edited"));
    }
    let joined = root.join(rel);
    let resolved = if joined.is_dir() {
        return Err(format!("{path} is a folder"));
    } else if joined.exists() {
        joined.canonicalize().map_err(|e| format!("{path}: {e}"))?
    } else {
        // A new file: its directory must exist and nothing after it may climb out.
        let name = joined
            .file_name()
            .filter(|_| !matches!(rel.components().next_back(), Some(Component::ParentDir)))
            .ok_or_else(|| format!("{path} isn't a valid file name"))?;
        let parent = joined
            .parent()
            .and_then(|p| p.canonicalize().ok())
            .ok_or_else(|| format!("the folder for {path} doesn't exist"))?;
        parent.join(name)
    };
    if !resolved.starts_with(root) {
        return Err(format!("{path} is outside the command's folder"));
    }
    Ok(resolved)
}

struct Planned {
    path: PathBuf,
    /// None when the file is new.
    before: Option<String>,
    after: String,
}

fn replace_once(contents: &str, old: &str, new: &str, path: &str) -> Result<String, String> {
    let try_replace = |old: &str, new: &str| match contents.matches(old).count() {
        1 => Ok(Some(contents.replacen(old, new, 1))),
        0 => Ok(None),
        _ => Err(format!(
            "the text to change appears more than once in {path}"
        )),
    };
    if let Some(done) = try_replace(old, new)? {
        return Ok(done);
    }
    // The model usually writes \n even when the file uses \r\n.
    if contents.contains("\r\n") && !old.contains('\r') {
        let crlf = |s: &str| s.replace('\n', "\r\n");
        if let Some(done) = try_replace(&crlf(old), &crlf(new))? {
            return Ok(done);
        }
    }
    Err(format!("the text to change wasn't found in {path}"))
}

/// Works out every file's new contents without writing anything.
fn plan(cwd: &Path, edits: &[Edit]) -> Result<Vec<Planned>, String> {
    let root = cwd
        .canonicalize()
        .map_err(|e| format!("{}: {e}", cwd.display()))?;
    let mut planned: Vec<Planned> = Vec::new();
    for edit in edits {
        let path = resolve(&root, &edit.path)?;
        // Several edits to one file apply in order.
        let current = match planned.iter().position(|p| p.path == path) {
            Some(i) => Some(planned.remove(i)),
            None if path.exists() => {
                if fs::metadata(&path).map_or(true, |m| !m.is_file() || m.len() > MAX_EDIT_BYTES) {
                    return Err(format!("{} isn't a file that can be edited", edit.path));
                }
                let text = fs::read_to_string(&path)
                    .map_err(|_| format!("{} isn't a text file", edit.path))?;
                Some(Planned {
                    path: path.clone(),
                    before: Some(text.clone()),
                    after: text,
                })
            }
            None => None,
        };
        planned.push(match current {
            Some(mut p) if !edit.old.is_empty() => {
                p.after = replace_once(&p.after, &edit.old, &edit.new, &edit.path)?;
                p
            }
            Some(_) => return Err(format!("{} already exists", edit.path)),
            None if edit.old.is_empty() => Planned {
                path,
                before: None,
                after: edit.new.clone(),
            },
            None => return Err(format!("{} doesn't exist", edit.path)),
        });
    }
    Ok(planned)
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    /// (file, backup file name or None when the fix created it)
    files: Vec<(PathBuf, Option<String>)>,
}

/// Applies the edits after backing up every file they touch. Returns the backup id.
pub fn apply(cwd: &Path, edits: &[Edit], backups: &Path, id: &str) -> Result<String, String> {
    if edits.is_empty() {
        return Err("There is nothing to apply.".into());
    }
    let planned = plan(cwd, edits)?;
    let dir = backups.join(id);
    fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create the backup: {e}"))?;
    let mut manifest = Manifest { files: Vec::new() };
    for (i, p) in planned.iter().enumerate() {
        let saved = match &p.before {
            Some(before) => {
                let name = i.to_string();
                fs::write(dir.join(&name), before)
                    .map_err(|e| format!("Couldn't create the backup: {e}"))?;
                Some(name)
            }
            None => None,
        };
        manifest.files.push((p.path.clone(), saved));
    }
    let json = serde_json::to_string(&manifest).map_err(|e| e.to_string())?;
    fs::write(dir.join("manifest.json"), json)
        .map_err(|e| format!("Couldn't create the backup: {e}"))?;

    for p in &planned {
        fs::write(&p.path, &p.after)
            .map_err(|e| format!("Couldn't write {}: {e}", p.path.display()))?;
    }
    prune(backups);
    Ok(id.to_string())
}

/// Puts back the files saved by `apply`.
pub fn undo(backups: &Path, id: &str) -> Result<(), String> {
    if id.is_empty() || id.contains(['/', '\\', '.']) {
        return Err("Unknown backup".into());
    }
    let dir = backups.join(id);
    let json = fs::read_to_string(dir.join("manifest.json"))
        .map_err(|_| "The backup for this fix is gone.".to_string())?;
    let manifest: Manifest = serde_json::from_str(&json).map_err(|e| e.to_string())?;
    for (path, saved) in manifest.files {
        match saved {
            Some(name) => fs::copy(dir.join(name), &path).map(|_| ()),
            None => fs::remove_file(&path),
        }
        .map_err(|e| format!("Couldn't restore {}: {e}", path.display()))?;
    }
    let _ = fs::remove_dir_all(dir);
    Ok(())
}

/// Keeps the newest backups (ids start with a timestamp).
fn prune(backups: &Path) {
    let Ok(entries) = fs::read_dir(backups) else {
        return;
    };
    let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    dirs.sort();
    let excess = dirs.len().saturating_sub(KEEP_BACKUPS);
    for dir in dirs.into_iter().take(excess) {
        let _ = fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("td-fix-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).unwrap();
        dir
    }

    fn edit(path: &str, old: &str, new: &str) -> Edit {
        Edit {
            path: path.into(),
            old: old.into(),
            new: new.into(),
        }
    }

    #[test]
    fn parses_json_inside_fences() {
        let fix = parse(
            "```json\n{\"explanation\":\" TTL is a string. \",\"edits\":[{\"path\":\"a.ts\",\"old\":\"x\",\"new\":\"y\"}],\"command\":\"\"}\n```",
        )
        .unwrap();
        assert_eq!(fix.explanation, "TTL is a string.");
        assert_eq!(fix.edits, vec![edit("a.ts", "x", "y")]);
        assert_eq!(fix.command, None);
        assert!(parse("no idea").is_err());
    }

    #[test]
    fn finds_files_mentioned_in_output() {
        let dir = tempdir("refs");
        fs::write(dir.join("src/token.ts"), "a").unwrap();
        fs::write(dir.join("package.json"), "{}").unwrap();
        let out = "FAIL src/token.ts\n  at (src/token.ts:12:5)\nsee ./package.json. or /etc/hosts";
        let files = referenced_files(out, &dir);
        let root = dir.canonicalize().unwrap();
        assert_eq!(
            files,
            vec![root.join("src/token.ts"), root.join("package.json")]
        );
        assert!(file_context(out, &dir).starts_with("<file path=\"src/token.ts\">\na\n</file>"));
    }

    #[test]
    fn refuses_paths_outside_the_folder() {
        let dir = tempdir("outside");
        let root = dir.canonicalize().unwrap();
        assert!(resolve(&root, "../escape.txt").is_err());
        assert!(resolve(&root, "/etc/hosts").is_err());
        assert!(resolve(&root, ".git/config").is_err());
        assert!(resolve(&root, "src/..").is_err());
        assert_eq!(
            resolve(&root, "src/new.ts").unwrap(),
            root.join("src/new.ts")
        );
    }

    #[test]
    fn applies_and_undoes_edits() {
        let dir = tempdir("apply");
        let backups = dir.join("backups");
        fs::write(dir.join("src/config.ts"), "const ttl = env ?? 900;\n").unwrap();
        let edits = [
            edit("src/config.ts", "env ?? 900", "Number(env ?? 900)"),
            edit("src/new.ts", "", "export {};\n"),
        ];
        apply(&dir, &edits, &backups, "1-a").unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("src/config.ts")).unwrap(),
            "const ttl = Number(env ?? 900);\n"
        );
        assert!(dir.join("src/new.ts").exists());

        undo(&backups, "1-a").unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("src/config.ts")).unwrap(),
            "const ttl = env ?? 900;\n"
        );
        assert!(!dir.join("src/new.ts").exists());
        assert!(undo(&backups, "../x").is_err());
    }

    #[test]
    fn rejects_edits_that_dont_match_and_writes_nothing() {
        let dir = tempdir("mismatch");
        fs::write(dir.join("a.txt"), "one\none\n").unwrap();
        fs::write(dir.join("b.txt"), "b\n").unwrap();
        let edits = [edit("b.txt", "b", "B"), edit("a.txt", "one", "two")];
        let err = apply(&dir, &edits, &dir.join("backups"), "x").unwrap_err();
        assert!(err.contains("more than once"), "{err}");
        assert_eq!(fs::read_to_string(dir.join("b.txt")).unwrap(), "b\n");

        let fix = validate(
            Fix {
                explanation: "e".into(),
                edits: vec![edit("a.txt", "three", "x")],
                command: None,
                note: None,
            },
            &dir,
        );
        assert!(fix.edits.is_empty() && fix.note.is_some());
    }

    #[test]
    fn matches_crlf_files() {
        let dir = tempdir("crlf");
        fs::write(dir.join("a.txt"), "x = 1\r\ny = 2\r\n").unwrap();
        apply(
            &dir,
            &[edit("a.txt", "x = 1\ny = 2", "x = 1\ny = 3")],
            &dir.join("b"),
            "c",
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("a.txt")).unwrap(),
            "x = 1\r\ny = 3\r\n"
        );
    }
}
