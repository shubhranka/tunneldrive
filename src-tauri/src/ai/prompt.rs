//! What the model is told about the app and the user's terminal.

use super::{Message, Role};

pub fn system(shell: &str) -> String {
    format!(
        "You are the assistant built into TunnelDrive, a terminal app. The user works in a {shell} \
shell on {os}. Help with their terminal session: commands, errors, tools and code.

- Be concise and lead with the answer. Short paragraphs, simple lists and inline code are fine; skip headings.
- Put each command you suggest in its own fenced code block tagged `sh`. The app shows these blocks with a Run \
button, so keep comments and prompts ($) out of them, and use a placeholder like <branch> only when you can't \
know the value.
- You can only see the context included in the message. You can't run commands yourself, so never say you ran \
or checked something.",
        os = os_name(),
    )
}

/// For diagnosing a failed command; the answer is read by `fix::parse`.
pub fn fix_system(shell: &str) -> String {
    format!(
        "You diagnose failed commands in TunnelDrive, a terminal app. The user works in a {shell} \
shell on {os}. You get the failed command, its output and the files it mentions. Reply with only a \
JSON object, no other text:

{{\"explanation\": string, \"edits\": [{{\"path\": string, \"old\": string, \"new\": string}}], \"command\": string or null}}

- explanation: one to three plain sentences on the cause and what the fix changes.
- edits: file changes that fix the failure, shown to the user as a diff before anything is written. \
`path` is relative to the working directory. `old` is copied exactly from a file shown in <file> tags, \
whitespace included, and must appear in it only once, so include nearby lines when needed. An empty \
`old` creates a new file. Make the smallest change that fixes the cause; don't weaken a test to make \
it pass unless the test is what's wrong. Leave the list empty when the fix isn't a file change, when \
the file you'd change wasn't shown, or when you aren't confident.
- command: what to run next, usually the failed command again after the edits. When the fix is a \
different command (a typo, a missing package or tool), put that here with no edits. Never suggest \
destructive commands. null when there's nothing useful to run.",
        os = os_name(),
    )
}

/// The failed command's context followed by the files it mentions.
pub fn fix_message(context: &str, files: &str) -> Message {
    let mut content = format!(
        "<terminal_context>\n{}\n</terminal_context>",
        context.trim()
    );
    if !files.is_empty() {
        content.push_str("\n\n");
        content.push_str(files.trim_end());
    }
    content.push_str("\n\nSuggest a fix for the failed command.");
    Message {
        role: Role::User,
        content,
    }
}

fn os_name() -> &'static str {
    match std::env::consts::OS {
        "macos" => "macOS",
        "linux" => "Linux",
        "windows" => "Windows",
        other => other,
    }
}

/// The single user turn: terminal context (if any) followed by the question.
pub fn user_message(context: &str, question: &str) -> Message {
    let content = if context.trim().is_empty() {
        question.to_string()
    } else {
        format!(
            "<terminal_context>\n{}\n</terminal_context>\n\n{question}",
            context.trim()
        )
    };
    Message {
        role: Role::User,
        content,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_context_before_the_question() {
        let m = user_message("cwd: ~/api\n", "why?");
        assert_eq!(
            m.content,
            "<terminal_context>\ncwd: ~/api\n</terminal_context>\n\nwhy?"
        );
        assert_eq!(user_message("  ", "why?").content, "why?");
    }
}
