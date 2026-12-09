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
