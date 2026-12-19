//! Command autosuggest: what to show the model and how to read its answer.

/// For `git commit`, whether its message should describe all tracked changes
/// (`-a`/`--all`) rather than the staged ones. None for other commands.
pub fn commit_scope(input: &str) -> Option<bool> {
    let mut words = input.split_whitespace();
    if words.next() != Some("git") || words.next() != Some("commit") {
        return None;
    }
    // Short flags that take a value end a cluster: in `-ma`, "a" is the message.
    let all = words.any(|w| match w.strip_prefix("--") {
        Some(long) => long == "all",
        None => w.strip_prefix('-').is_some_and(|short| {
            short
                .chars()
                .take_while(|c| !"mFCcSt".contains(*c))
                .any(|c| c == 'a')
        }),
    });
    Some(all)
}

/// The text to add after `input`, from the model's answer (the full command).
/// None when the answer doesn't extend what was typed.
pub fn completion(input: &str, answer: &str) -> Option<String> {
    let line = answer
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("```"))?;
    let line = line
        .strip_prefix('`')
        .and_then(|l| l.strip_suffix('`'))
        .unwrap_or(line);
    let line = line.strip_prefix("$ ").unwrap_or(line);
    let rest = line.strip_prefix(input).or_else(|| {
        // Models often drop a trailing space the user typed.
        let trimmed = input.trim_end();
        let rest = line.strip_prefix(trimmed)?;
        (trimmed != input).then(|| rest.trim_start())
    })?;
    let rest = rest.trim_end();
    (!rest.is_empty()).then(|| rest.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_commit_scope() {
        assert_eq!(commit_scope("git commit -am "), Some(true));
        assert_eq!(commit_scope("git commit --all -m"), Some(true));
        assert_eq!(commit_scope("git commit -m"), Some(false));
        assert_eq!(commit_scope("git commit -ma"), Some(false));
        assert_eq!(commit_scope("git commit"), Some(false));
        assert_eq!(commit_scope("git status"), None);
        assert_eq!(commit_scope("echo git commit -a"), None);
    }

    #[test]
    fn reads_the_completion() {
        let input = "git commit -am ";
        let full = r#"git commit -am "fix(auth): parse TOKEN_TTL as number""#;
        let rest = Some(r#""fix(auth): parse TOKEN_TTL as number""#.to_string());
        assert_eq!(completion(input, full), rest);
        assert_eq!(completion(input, &format!("```sh\n{full}\n```")), rest);
        assert_eq!(completion(input, &format!("`{full}`")), rest);
        assert_eq!(completion(input, &format!("$ {full}\n")), rest);
        // The model dropped the space the user typed.
        assert_eq!(
            completion(input, r#"git commit -am"fix""#),
            Some(r#""fix""#.into())
        );
        assert_eq!(completion("ls -l", "ls -la"), Some("a".into()));
        assert_eq!(completion("git co", "git co"), None);
        assert_eq!(completion("git co", "Try git checkout"), None);
    }
}
