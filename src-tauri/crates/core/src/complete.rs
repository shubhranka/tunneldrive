//! Tab completion of file and folder names at the prompt. TunnelDrive edits the
//! input line itself, so the shell's own completion never sees it.

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Completion {
    /// The input with its last word completed as far as the matches agree.
    pub input: String,
    /// Every match, sorted, folders ending in `/`.
    pub matches: Vec<String>,
}

/// Commands that only take folders.
const FOLDER_COMMANDS: [&str; 3] = ["cd", "pushd", "rmdir"];

/// The word being typed at the end of the input.
#[derive(Default)]
struct Word {
    /// Unquoted text.
    text: String,
    /// Byte offset in the input where the part after the last `/` starts.
    name_start: usize,
    /// The quote open at `name_start`, and at the end of the input.
    quote_at_name: Option<char>,
    quote: Option<char>,
    /// The command this word is an argument of; None when it is the command.
    command: Option<String>,
}

fn last_word(input: &str) -> Word {
    let mut word = Word::default();
    let mut in_word = false;
    // The next word is a redirect's file, not the command or its argument.
    let mut redirect = false;
    let mut chars = input.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        let end = i + c.len_utf8();
        let literal = match (word.quote, c) {
            (Some(q), c) if c == q => {
                word.quote = None;
                continue;
            }
            (None, '\'' | '"') => {
                word.quote = Some(c);
                in_word = true;
                continue;
            }
            (None, '\\') => chars.next().map(|(_, c)| c),
            (Some('"'), '\\') => match chars.peek() {
                Some((_, '"' | '\\' | '$' | '`')) => chars.next().map(|(_, c)| c),
                _ => Some(c),
            },
            (None, c) if c.is_whitespace() || ";|&()<>".contains(c) => {
                if in_word && !redirect && word.command.is_none() {
                    word.command = Some(std::mem::take(&mut word.text));
                }
                if in_word {
                    redirect = false;
                }
                match c {
                    ';' | '|' | '&' | '(' | ')' | '\n' => {
                        word.command = None;
                        redirect = false;
                    }
                    '<' | '>' => redirect = true,
                    _ => {}
                }
                in_word = false;
                word.text.clear();
                word.name_start = end;
                word.quote_at_name = None;
                continue;
            }
            // `--file=pa`, `NAME=pa`: complete what follows.
            (None, '=') if in_word => {
                word.text.clear();
                word.name_start = end;
                continue;
            }
            (_, c) => Some(c),
        };
        in_word = true;
        let Some(literal) = literal else { continue };
        word.text.push(literal);
        if literal == '/' {
            word.name_start = chars.peek().map_or(input.len(), |(i, _)| *i);
            word.quote_at_name = word.quote;
        }
    }
    if redirect && word.command.is_none() {
        word.command = Some(String::new());
    }
    word
}

/// Writes `name` so the shell reads it literally inside `quote`.
fn escape(name: &str, quote: Option<char>) -> String {
    let mut out = String::new();
    for (i, c) in name.chars().enumerate() {
        match quote {
            Some('\'') if c == '\'' => out.push_str("'\\'"),
            Some('"') if "\"\\$`".contains(c) => out.push('\\'),
            None if c.is_ascii_whitespace()
                || "\\'\"$`;|&()<>*?[]{}!#=^".contains(c)
                || (c == '~' && i == 0) =>
            {
                out.push('\\')
            }
            _ => {}
        }
        out.push(c);
    }
    out
}

fn common_prefix<'a>(a: &'a str, b: &str) -> &'a str {
    let end = a
        .char_indices()
        .zip(b.chars())
        .find(|((_, x), y)| x != y)
        .map_or(a.len().min(b.len()), |((i, _), _)| i);
    &a[..end]
}

/// Names in `dir` starting with `prefix`, sorted, folders ending in `/`.
fn list(dir: &Path, prefix: &str, folders_only: bool) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let names: Vec<String> = entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        // Names with newlines or escape codes can't be typed or shown safely.
        .filter(|n| !n.chars().any(char::is_control))
        .filter(|n| prefix.starts_with('.') || !n.starts_with('.'))
        .collect();
    let mut found: Vec<&String> = names.iter().filter(|n| n.starts_with(prefix)).collect();
    if found.is_empty() {
        let lower = prefix.to_lowercase();
        found = names
            .iter()
            .filter(|n| n.to_lowercase().starts_with(&lower))
            .collect();
    }
    let mut matches: Vec<String> = found
        .into_iter()
        .filter_map(|n| match dir.join(n).is_dir() {
            true => Some(format!("{n}/")),
            false => (!folders_only).then(|| n.clone()),
        })
        .collect();
    matches.sort();
    matches
}

/// Completes the last word of `input` (the text before the cursor) as a path.
/// None when nothing matches.
pub fn complete(input: &str, cwd: &Path, home: Option<&Path>) -> Option<Completion> {
    let word = last_word(input);
    // A bare first word is a command name, not a file.
    if word.command.is_none() && !word.text.contains('/') {
        return None;
    }
    let (dir, prefix) = match word.text.rfind('/') {
        Some(i) => word.text.split_at(i + 1),
        None => ("", word.text.as_str()),
    };
    let folder: PathBuf = match (dir.strip_prefix("~/"), home) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => cwd.join(dir),
    };
    let folders_only = word
        .command
        .as_deref()
        .is_some_and(|c| FOLDER_COMMANDS.contains(&c));
    let matches = list(&folder, prefix, folders_only);

    let first = matches.first()?;
    let common = matches
        .iter()
        .fold(first.as_str(), |a, b| common_prefix(a, b));
    // Matches that differ only in case can agree on less than was typed.
    if common.len() < prefix.len() {
        return Some(Completion {
            input: input.into(),
            matches,
        });
    }
    let mut out = input[..word.name_start].to_string();
    if word.quote_at_name != word.quote {
        out.extend(word.quote_at_name);
        out.extend(word.quote);
    }
    out.push_str(&escape(common, word.quote));
    if matches.len() == 1 && !common.ends_with('/') {
        out.extend(word.quote);
        out.push(' ');
    }
    Some(Completion {
        input: out,
        matches,
    })
}

/// `complete` off the calling thread, since folders can be on slow disks.
pub async fn path_complete(input: String, cwd: String) -> Result<Option<Completion>, String> {
    tokio::task::spawn_blocking(move || {
        complete(&input, Path::new(&cwd), std::env::home_dir().as_deref())
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Dir(PathBuf);
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn setup(name: &str) -> Dir {
        let dir = std::env::temp_dir().join(format!("td-complete-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for d in ["internal/server", "docs", "My Project/src", ".git"] {
            fs::create_dir_all(dir.join(d)).unwrap();
        }
        for f in [
            "Makefile",
            "coverage.html",
            "coverage.out",
            "go.mod",
            "it's",
            "internal/main.go",
            "My Project/a b.txt",
        ] {
            fs::write(dir.join(f), "").unwrap();
        }
        Dir(dir)
    }

    #[test]
    fn completes_paths() {
        let dir = setup("paths");
        let table = [
            ("go run int", "go run internal/"),
            ("go run ./int", "go run ./internal/"),
            ("go run internal/m", "go run internal/main.go "),
            ("cat cov", "cat coverage."),
            ("cat make", "cat Makefile "),
            ("cat .g", "cat .git/"),
            ("cat ~/int", "cat ~/internal/"),
            ("ls && cat go", "ls && cat go.mod "),
            ("cat <go", "cat <go.mod "),
            ("x --file=go", "x --file=go.mod "),
            ("./int", "./internal/"),
            // Quoting
            ("cd My", "cd My\\ Project/"),
            ("cd My\\ P", "cd My\\ Project/"),
            ("cat My\\ Project/a", "cat My\\ Project/a\\ b.txt "),
            ("cat \"My P", "cat \"My Project/"),
            ("cat \"My Project/a", "cat \"My Project/a b.txt\" "),
            ("cat \"My Project\"/a", "cat \"My Project\"/a\\ b.txt "),
            ("cat it", "cat it\\'s "),
            ("cat 'it", "cat 'it'\\''s' "),
        ];
        for (input, want) in table {
            let got = complete(input, &dir.0, Some(&dir.0)).map(|c| c.input);
            assert_eq!(got.as_deref(), Some(want), "{input}");
        }
    }

    #[test]
    fn lists_matches() {
        let dir = setup("lists");
        let matches = |input| complete(input, &dir.0, None).map(|c| c.matches);
        assert_eq!(
            matches("cat coverage."),
            Some(vec!["coverage.html".into(), "coverage.out".into()])
        );
        // Only folders after cd, and hidden ones only when asked for.
        assert_eq!(
            matches("cd "),
            Some(vec![
                "My Project/".into(),
                "docs/".into(),
                "internal/".into()
            ])
        );
        assert_eq!(matches("cd go"), None);
        assert_eq!(matches("cat nothing"), None);
        assert_eq!(matches("cat missing/x"), None);
        // Command names aren't files.
        assert_eq!(matches("int"), None);
        assert_eq!(matches("ls; int"), None);
        assert_eq!(matches(""), None);
    }
}
