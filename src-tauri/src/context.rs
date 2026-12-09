//! Context chips for the composer: cwd, git branch and dirty count, project runtime.

use serde::Serialize;
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GitInfo {
    pub branch: String,
    pub dirty: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShellContext {
    pub cwd: String,
    pub git: Option<GitInfo>,
    pub runtime: Option<String>,
}

/// Shortens a path under the home directory to `~/…`.
pub fn display_path(path: &str, home: Option<&Path>) -> String {
    if let Some(home) = home.and_then(|h| h.to_str()) {
        if path == home {
            return "~".into();
        }
        if let Some(rest) = path.strip_prefix(home).and_then(|r| r.strip_prefix('/')) {
            return format!("~/{rest}");
        }
    }
    path.into()
}

/// Runs a tool in `cwd` with the shell's `PATH` when known; its stdout on success.
fn run(program: &str, args: &[&str], cwd: &str, path_env: Option<&str>) -> Option<String> {
    let mut cmd = Command::new(program);
    cmd.args(args).current_dir(cwd);
    if let Some(p) = path_env {
        cmd.env("PATH", p);
    }
    let out = cmd.output().ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Gathers context for `cwd`.
pub fn gather(cwd: &str, path_env: Option<&str>) -> ShellContext {
    let git = run(
        "git",
        &["status", "--porcelain=v2", "--branch"],
        cwd,
        path_env,
    )
    .as_deref()
    .and_then(parse_git_status);
    let runtime = detect_runtime(Path::new(cwd)).and_then(|(tool, args)| {
        run(tool, args, cwd, path_env).and_then(|out| format_runtime(tool, &out))
    });

    ShellContext {
        cwd: display_path(cwd, std::env::home_dir().as_deref()),
        git,
        runtime,
    }
}

/// The changes a commit would include: everything tracked with `all` (`git commit -a`),
/// otherwise what's staged. Cut to `max` bytes at a line break; None when empty.
pub fn git_diff(cwd: &str, path_env: Option<&str>, all: bool, max: usize) -> Option<String> {
    let args: &[&str] = if all {
        &["diff", "--no-color", "HEAD"]
    } else {
        &["diff", "--no-color", "--cached"]
    };
    let diff = run("git", args, cwd, path_env)?;
    if diff.trim().is_empty() {
        return None;
    }
    if diff.len() <= max {
        return Some(diff);
    }
    let mut end = max;
    while !diff.is_char_boundary(end) {
        end -= 1;
    }
    let cut = &diff[..end];
    let cut = cut.rfind('\n').map_or(cut, |i| &cut[..i]);
    Some(format!("{cut}\n[…diff trimmed]"))
}

fn parse_git_status(out: &str) -> Option<GitInfo> {
    let mut branch = None;
    let mut dirty = 0;
    for line in out.lines() {
        if let Some(head) = line.strip_prefix("# branch.head ") {
            branch = Some(if head == "(detached)" {
                "detached".into()
            } else {
                head.into()
            });
        } else if !line.starts_with('#') && !line.is_empty() {
            dirty += 1;
        }
    }
    Some(GitInfo {
        branch: branch?,
        dirty,
    })
}

/// Finds the nearest project marker at or above `cwd` and the command that reports its runtime.
fn detect_runtime(cwd: &Path) -> Option<(&'static str, &'static [&'static str])> {
    const MARKERS: &[(&str, &str, &[&str])] = &[
        ("package.json", "node", &["--version"]),
        ("Cargo.toml", "rustc", &["--version"]),
        ("go.mod", "go", &["version"]),
        ("pyproject.toml", "python3", &["--version"]),
        ("requirements.txt", "python3", &["--version"]),
    ];
    let home = std::env::home_dir();
    for dir in cwd.ancestors() {
        if home.as_deref() == Some(dir) {
            break;
        }
        if let Some((_, tool, args)) = MARKERS.iter().find(|(m, _, _)| dir.join(m).exists()) {
            return Some((tool, args));
        }
    }
    None
}

/// Turns a `--version` line into a chip label like `node 22.11`.
fn format_runtime(tool: &str, out: &str) -> Option<String> {
    let label = match tool {
        "python3" => "python",
        "rustc" => "rust",
        other => other,
    };
    let version = out
        .split_whitespace()
        .map(|w| w.trim_start_matches("go").trim_start_matches('v'))
        .find(|w| w.chars().next().is_some_and(|c| c.is_ascii_digit()))?;
    let short: Vec<&str> = version.split('.').take(2).collect();
    Some(format!("{label} {}", short.join(".")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortens_home_paths() {
        let home = Path::new("/Users/me");
        assert_eq!(display_path("/Users/me", Some(home)), "~");
        assert_eq!(display_path("/Users/me/acme/api", Some(home)), "~/acme/api");
        assert_eq!(display_path("/Users/meme", Some(home)), "/Users/meme");
        assert_eq!(display_path("/tmp", None), "/tmp");
    }

    #[test]
    fn parses_git_status() {
        let out = "# branch.oid abc\n# branch.head main\n1 .M N... 100644 100644 100644 a b src/a.ts\n? new.txt\n";
        assert_eq!(
            parse_git_status(out),
            Some(GitInfo {
                branch: "main".into(),
                dirty: 2
            })
        );
        assert_eq!(
            parse_git_status("# branch.head (detached)\n"),
            Some(GitInfo {
                branch: "detached".into(),
                dirty: 0
            })
        );
        assert_eq!(parse_git_status(""), None);
    }

    #[test]
    fn formats_runtime_versions() {
        assert_eq!(
            format_runtime("node", "v22.11.0\n").as_deref(),
            Some("node 22.11")
        );
        assert_eq!(
            format_runtime("rustc", "rustc 1.98.0 (88d9e12ae 2026-08-18)").as_deref(),
            Some("rust 1.98")
        );
        assert_eq!(
            format_runtime("go", "go version go1.22.1 darwin/arm64").as_deref(),
            Some("go 1.22")
        );
        assert_eq!(
            format_runtime("python3", "Python 3.12.1").as_deref(),
            Some("python 3.12")
        );
        assert_eq!(format_runtime("node", "nope"), None);
    }
}
