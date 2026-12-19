//! Keeps secrets out of what the AI sees. Before a request, secrets in the text
//! become placeholders like `__SECRET_1__`; in the reply, placeholders become
//! the real values again, so the user sees and runs the real thing.
//!
//! Detection is by pattern: known token formats, private key blocks, and values
//! next to a secret-sounding name (`API_KEY=…`, `--password …`, a password in a
//! URL). The user can add patterns and exact values. A secret with no label and
//! no known format can still get through.

use regex::{Captures, Regex};
use std::collections::BTreeSet;
use std::sync::{Arc, LazyLock, Mutex};

const PREFIX: &str = "__SECRET_";

static PLACEHOLDER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"__SECRET_(\d+)__").unwrap());

/// Replaced whole.
static TOKENS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----",
        r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
        r"\bgh[pousr]_[A-Za-z0-9]{36,}\b",
        r"\bgithub_pat_[A-Za-z0-9_]{22,}\b",
        r"\bglpat-[A-Za-z0-9_-]{20,}",
        r"\bxox[abposr]-[A-Za-z0-9-]{10,}",
        r"\bsk-ant-[A-Za-z0-9_-]{20,}",
        r"\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}",
        r"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}",
        r"\bAIza[0-9A-Za-z_-]{35}",
        r"\bnpm_[A-Za-z0-9]{36}\b",
        r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}",
    ]
    .iter()
    .map(|p| Regex::new(p).unwrap())
    .collect()
});

/// Only the `v` group is replaced.
static LABELLED: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        // scheme://user:password@host
        r"[A-Za-z][A-Za-z0-9+.-]*://[^\s:/@]+:(?P<v>[^\s@/]+)@",
        // Authorization: Bearer …
        r"(?i)\b(?:bearer|basic)\s+(?P<v>[A-Za-z0-9._~+/=-]{12,})",
        // --password …, --token=…, --http-password …, --db-pass=…
        r#"(?i)(?:^|\s)--?(?:\w+-)*(?:password|passwd|pass|passphrase|token|secret|api-?key|access-?key|auth-?token|client-?secret)(?:\s+|=)["']?(?P<v>[^\s"']{4,})"#,
        // API_KEY=…, "client_secret": "…", password: …, X-Api-Key: …
        r#"(?i)\b[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["']?(?P<v>[^\s"'`,;]{6,})"#,
    ]
    .iter()
    .chain(COMMANDS)
    .map(|p| Regex::new(p).unwrap())
    .collect()
});

/// Commands that take a secret in their own way, mostly short flags whose
/// meaning depends on the command. `[^\n|;&]*?` keeps each rule within one
/// command, so `-p` after a pipe or `;` belongs to the next one.
const COMMANDS: &[&str] = &[
    // mysql -pSECRET (attached; `-p` alone prompts, `-p db` names a database)
    r"\b(?:mysql|mysqldump|mysqladmin|mysqlimport|mariadb|mariadb-dump)\b[^\n|;&]*?\s-p(?P<v>[^\s'\x22]{3,})",
    // sshpass -p SECRET
    r"\bsshpass\b[^\n|;&]*?\s-p\s*['\x22]?(?P<v>[^\s'\x22]+)",
    // curl -u user:SECRET, --proxy-user user:SECRET
    r"\b(?:curl|wget|http|https)\b[^\n|;&]*?\s(?:-u|-U|--user|--proxy-user)[\s=]*['\x22]?[^\s:'\x22]+:(?P<v>[^\s'\x22]+)",
    // docker login -p SECRET, also podman, helm, oras, skopeo
    r"\b(?:docker|podman|nerdctl|helm|oras|skopeo|buildah)\b[^\n|;&]*?\blogin\b[^\n|;&]*?\s-p\s*['\x22]?(?P<v>[^\s'\x22]+)",
    // redis-cli -a SECRET
    r"\bredis-cli\b[^\n|;&]*?\s-a\s*['\x22]?(?P<v>[^\s'\x22]+)",
    // mongosh -p SECRET (not `-p` followed by another flag)
    r"\bmongo(?:sh|dump|restore|import|export|stat|top)?\b[^\n|;&]*?\s-p\s+['\x22]?(?P<v>[^\s'\x22-][^\s'\x22]*)",
    // ldapsearch -w SECRET
    r"\bldap(?:search|add|modify|delete|passwd|compare|whoami|modrdn)\b[^\n|;&]*?\s-w\s*['\x22]?(?P<v>[^\s'\x22]+)",
    // sqlcmd -P SECRET
    r"\b(?:sqlcmd|bcp|osql)\b[^\n|;&]*?\s-P\s*['\x22]?(?P<v>[^\s'\x22]+)",
    // zip -P SECRET, 7z -pSECRET
    r"\b(?:zip|unzip|zipcloak)\b[^\n|;&]*?\s-P\s*['\x22]?(?P<v>[^\s'\x22]+)",
    r"\b7z[ar]?\b[^\n|;&]*?\s-p(?P<v>[^\s'\x22]+)",
    // ssh-keygen -N SECRET (new passphrase), -P SECRET (old one)
    r"\bssh-keygen\b[^\n|;&]*?\s-[NP]\s*['\x22]?(?P<v>[^\s'\x22]+)",
    // openssl … -passin pass:SECRET, -k SECRET (env:, file: and fd: are references)
    r"\bopenssl\b[^\n|;&]*?\s-pass(?:in|out)?\s+['\x22]?pass:(?P<v>[^\s'\x22]+)",
    r"\bopenssl\b[^\n|;&]*?\s-k\s+['\x22]?(?P<v>[^\s'\x22]+)",
    // gpg --passphrase is the flag rule; smbclient -U user%SECRET
    r"\b(?:smbclient|rpcclient|smbmap|smbcacls|net)\b[^\n|;&]*?\s-U\s*['\x22]?[^\s%'\x22]+%(?P<v>[^\s'\x22]+)",
    // aws configure set aws_secret_access_key SECRET
    r"\baws\s+configure\s+set\s+\S*(?:secret|token|key)\S*\s+['\x22]?(?P<v>[^\s'\x22]+)",
    // gh secret set NAME --body SECRET
    r"\bgh\s+(?:secret|variable)\s+set\b[^\n|;&]*?\s(?:-b|--body)[\s=]+['\x22]?(?P<v>[^\s'\x22]+)",
    // kubectl create secret … --from-literal=name=SECRET
    r"--from-literal[\s=]+['\x22]?[^=\s'\x22]+=(?P<v>[^\s'\x22]+)",
    // vault login TOKEN (not -method=… or key=value)
    r"\bvault\s+login\s+(?:-\S+\s+)*['\x22]?(?P<v>[^\s'\x22=-][^\s'\x22=]{7,})(?:['\x22]|\s|$)",
    // htpasswd -b file user SECRET
    r"\bhtpasswd\s+-\w*b\w*\s+\S+\s+\S+\s+['\x22]?(?P<v>[^\s'\x22]+)",
    // echo SECRET | docker login --password-stdin (also sudo -S, chpasswd, passwd --stdin)
    r"\b(?:echo|printf)\s+(?:-n\s+)?['\x22]?(?P<v>[^\s'\x22|]+)['\x22]?\s*\|[^\n;&]*?(?:--password-stdin|\bsudo\s+(?:-\w+\s+)*-S\b|\bchpasswd\b|\bpasswd\s+--stdin\b)",
    // chpasswd <<< 'user:SECRET'
    r"\bchpasswd\s*<<<\s*['\x22]?[^:\s'\x22]+:(?P<v>[^\s'\x22]+)",
    // useradd -p HASH, usermod -p HASH
    r"\buser(?:add|mod)\b[^\n|;&]*?\s-p\s+['\x22]?(?P<v>[^\s'\x22]+)",
    // az login -p SECRET
    r"\baz\s+login\b[^\n|;&]*?\s-p\s+['\x22]?(?P<v>[^\s'\x22]+)",
    // psql/pg_dump connection strings: password=SECRET is the assignment rule
];

/// Words that follow `password:` or `token =` without being secrets.
const NOT_SECRETS: &[&str] = &[
    "true",
    "false",
    "null",
    "none",
    "undefined",
    "required",
    "optional",
    "string",
    "number",
    "boolean",
    "secret",
    "password",
    "token",
    "string)",
];

fn looks_like_value(v: &str) -> bool {
    !(v.starts_with('$')
        || v.starts_with('<')
        || v.starts_with('{')
        || v.starts_with('(')
        || v.contains(PREFIX)
        || v.chars()
            .all(|c| c == '*' || c == '•' || c == 'x' || c == 'X')
        || NOT_SECRETS.contains(&v.to_ascii_lowercase().as_str()))
}

/// The secrets seen so far, numbered from 1, for the life of the process. Never
/// saved or logged.
#[derive(Default)]
pub struct Redactor {
    values: Mutex<Vec<String>>,
}

impl Redactor {
    pub fn new() -> Self {
        Self::default()
    }

    fn placeholder_for(&self, value: &str) -> usize {
        let mut values = self.values.lock().unwrap();
        match values.iter().position(|v| v == value) {
            Some(i) => i + 1,
            None => {
                values.push(value.to_string());
                values.len()
            }
        }
    }

    fn value(&self, n: usize) -> Option<String> {
        self.values.lock().unwrap().get(n.checked_sub(1)?).cloned()
    }

    fn unmask_with(&self, text: &str, escape: fn(&str) -> String) -> String {
        PLACEHOLDER
            .replace_all(text, |c: &Captures| {
                let n = c[1].parse().unwrap_or(0);
                self.value(n)
                    .map(|v| escape(&v))
                    .unwrap_or_else(|| c[0].to_string())
            })
            .into_owned()
    }
}

/// What to hide for one request, and which secrets it hid.
pub struct Masking {
    redactor: Arc<Redactor>,
    enabled: bool,
    /// The user's exact values, longest first so one inside another is found whole.
    values: Vec<String>,
    /// The user's patterns; a capture group, if any, is what gets hidden.
    patterns: Vec<Regex>,
    used: BTreeSet<usize>,
}

impl Masking {
    pub fn new(
        redactor: Arc<Redactor>,
        enabled: bool,
        mut values: Vec<String>,
        patterns: Vec<Regex>,
    ) -> Self {
        values.retain(|v| !v.is_empty());
        values.sort_by_key(|v| std::cmp::Reverse(v.len()));
        Self {
            redactor,
            enabled,
            values,
            patterns,
            used: BTreeSet::new(),
        }
    }

    /// No masking, for when the setting is off.
    pub fn off(redactor: Arc<Redactor>) -> Self {
        Self::new(redactor, false, Vec::new(), Vec::new())
    }

    /// How many different secrets this request hid.
    pub fn hidden(&self) -> usize {
        self.used.len()
    }

    fn placeholder(&mut self, value: &str) -> String {
        let n = self.redactor.placeholder_for(value);
        self.used.insert(n);
        format!("{PREFIX}{n}__")
    }

    pub fn mask(&mut self, text: &str) -> String {
        if !self.enabled {
            return text.to_string();
        }
        let mut text = text.to_string();
        for value in self.values.clone() {
            if text.contains(&value) {
                let placeholder = self.placeholder(&value);
                text = text.replace(&value, &placeholder);
            }
        }
        for re in TOKENS.iter() {
            text = self.replace(re, &text, None);
        }
        for re in LABELLED.iter() {
            text = self.replace(re, &text, Some("v"));
        }
        for re in self.patterns.clone() {
            let group = (re.captures_len() > 1).then_some("1");
            text = self.replace(&re, &text, group);
        }
        text
    }

    /// Replaces each match (or its `group`) with a placeholder.
    fn replace(&mut self, re: &Regex, text: &str, group: Option<&str>) -> String {
        let mut out = String::with_capacity(text.len());
        let mut last = 0;
        for caps in re.captures_iter(text) {
            let m = match group {
                Some("1") => caps.get(1),
                Some(name) => caps.name(name),
                None => caps.get(0),
            };
            let Some(m) = m else { continue };
            let value = m.as_str();
            if value.is_empty() || (group.is_some() && !looks_like_value(value)) {
                continue;
            }
            if value.contains(PREFIX) {
                continue;
            }
            out.push_str(&text[last..m.start()]);
            out.push_str(&self.placeholder(value));
            last = m.end();
        }
        out.push_str(&text[last..]);
        out
    }

    /// Puts the real values back.
    pub fn unmask(&self, text: &str) -> String {
        if !self.enabled {
            return text.to_string();
        }
        self.redactor.unmask_with(text, str::to_string)
    }

    /// Puts the real values back inside JSON strings, escaped.
    pub fn unmask_json(&self, text: &str) -> String {
        if !self.enabled {
            return text.to_string();
        }
        self.redactor.unmask_with(text, |v| {
            let quoted = serde_json::to_string(v).unwrap_or_default();
            quoted[1..quoted.len() - 1].to_string()
        })
    }

    /// For a reply that streams in pieces.
    pub fn stream(&self) -> StreamUnmask {
        StreamUnmask {
            redactor: self.redactor.clone(),
            enabled: self.enabled,
            pending: String::new(),
        }
    }
}

/// Puts values back in a streamed reply, holding back the end of a piece that
/// might be the start of a placeholder until the rest arrives.
pub struct StreamUnmask {
    redactor: Arc<Redactor>,
    enabled: bool,
    pending: String,
}

impl StreamUnmask {
    pub fn feed(&mut self, text: &str) -> String {
        if !self.enabled {
            return text.to_string();
        }
        self.pending.push_str(text);
        let after_last = PLACEHOLDER
            .find_iter(&self.pending)
            .last()
            .map_or(0, |m| m.end());
        let cut = self.pending[after_last..]
            .char_indices()
            .find(|&(i, c)| c == '_' && is_partial(&self.pending[after_last + i..]))
            .map_or(self.pending.len(), |(i, _)| after_last + i);
        let ready: String = self.pending.drain(..cut).collect();
        self.redactor.unmask_with(&ready, str::to_string)
    }

    pub fn finish(&mut self) -> String {
        let rest = std::mem::take(&mut self.pending);
        if self.enabled {
            self.redactor.unmask_with(&rest, str::to_string)
        } else {
            rest
        }
    }
}

/// Whether `text` could be the start of a placeholder (but isn't a whole one).
fn is_partial(text: &str) -> bool {
    if PREFIX.starts_with(text) {
        return true;
    }
    let Some(rest) = text.strip_prefix(PREFIX) else {
        return false;
    };
    let digits = rest.trim_end_matches('_');
    let underscores = rest.len() - digits.len();
    !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) && underscores <= 1
}

/// Compiles the user's patterns, saying which one is invalid.
pub fn compile(patterns: &[String]) -> Result<Vec<Regex>, String> {
    patterns
        .iter()
        .filter(|p| !p.trim().is_empty())
        .map(|p| Regex::new(p).map_err(|e| format!("“{p}” isn't a valid pattern: {e}")))
        .collect()
}

/// Marks where the secret goes in a command template.
pub const SECRET_MARK: &str = "{secret}";

/// The secret's value: up to the next space or quote.
const SECRET_VALUE: &str = r#"(?P<v>[^\s'"]+)"#;
/// The end of a word, then any other arguments before the next one.
const GAP: &str = r"\s+(?:[^\n|;&]*?\s)?";

/// One word of a template: text, `*` for any text, `{secret}` for the value.
fn template_word(word: &str) -> String {
    let mut out = String::new();
    let mut rest = word;
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix(SECRET_MARK) {
            // A quote may open the value, as in `-k 'abc'`.
            if out.is_empty() {
                out.push_str(r#"['"]?"#);
            }
            out.push_str(SECRET_VALUE);
            rest = after;
        } else if let Some(after) = rest.strip_prefix('*') {
            out.push_str(r#"[^\s'"]*?"#);
            rest = after;
        } else {
            let ch = rest.chars().next().unwrap();
            out.push_str(&regex::escape(&ch.to_string()));
            rest = &rest[ch.len_utf8()..];
        }
    }
    out
}

/// Turns a command the user wrote, like `mytool login -k {secret}`, into a rule.
///
/// The first word is the command; the other words must follow in order within
/// the same command, with other arguments allowed between them. `{secret}` and
/// `*` words come straight after the word before them. A template can also be a
/// lone `NAME={secret}`.
pub fn compile_command(template: &str) -> Result<Regex, String> {
    let words: Vec<&str> = template.split_whitespace().collect();
    let marks = template.matches(SECRET_MARK).count();
    if marks != 1 {
        return Err(format!(
            "“{template}” needs {SECRET_MARK} once, where the secret goes"
        ));
    }
    let (first, rest) = words.split_first().ok_or("A command can't be empty")?;
    let mut pattern = String::new();
    if first.contains(SECRET_MARK) {
        if !rest.is_empty() || first.starts_with(SECRET_MARK) || first.starts_with('*') {
            return Err(format!(
                "“{template}” should start with the command's name, like mytool -p {SECRET_MARK}"
            ));
        }
        // NAME={secret} on its own.
        pattern.push_str(r"(?:^|[\s;&|(])");
        pattern.push_str(&template_word(first));
    } else {
        if first.contains('*') || first.starts_with('-') {
            return Err(format!(
                "“{template}” should start with the command's name, like mytool -p {SECRET_MARK}"
            ));
        }
        // ./mytool and /usr/local/bin/mytool count too.
        pattern.push_str(r"(?:^|[\s;&|(])(?:\S*/)?");
        pattern.push_str(&regex::escape(first));
        for word in rest {
            let follows_directly = word.starts_with(SECRET_MARK) || word.starts_with('*');
            pattern.push_str(if follows_directly { r"\s+" } else { GAP });
            pattern.push_str(&template_word(word));
        }
    }
    Regex::new(&pattern).map_err(|e| format!("“{template}” couldn't be used: {e}"))
}

/// Compiles the user's command templates, saying which one is wrong.
pub fn compile_commands(templates: &[String]) -> Result<Vec<Regex>, String> {
    templates
        .iter()
        .filter(|t| !t.trim().is_empty())
        .map(|t| compile_command(t.trim()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn masking() -> Masking {
        Masking::new(Arc::new(Redactor::new()), true, Vec::new(), Vec::new())
    }

    fn masked(text: &str) -> String {
        masking().mask(text)
    }

    #[test]
    fn hides_known_token_formats() {
        for token in [
            "AKIAIOSFODNN7EXAMPLE",
            "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
            "github_pat_11ABCDEFG0123456789_abcdefghij",
            "xoxb-123456789012-abcdefghijkl",
            "sk-ant-api03-abcdefghijklmnopqrstuv",
            "sk-proj-abcdefghijklmnopqrstuvwxyz",
            "sk_live_abcdefghijklmnop1234",
            "AIzaSyA1234567890abcdefghijklmnopqrstuv",
            "glpat-abcdefghijklmnopqrst",
            "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop",
        ] {
            assert_eq!(
                masked(&format!("use {token} now")),
                "use __SECRET_1__ now",
                "{token}"
            );
        }
        let key =
            "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\ndef\n-----END OPENSSH PRIVATE KEY-----";
        assert_eq!(
            masked(&format!("cat id\n{key}\n$")),
            "cat id\n__SECRET_1__\n$"
        );
    }

    #[test]
    fn hides_labelled_values_only() {
        assert_eq!(
            masked("psql postgres://me:hunter22@db:5432/app"),
            "psql postgres://me:__SECRET_1__@db:5432/app"
        );
        assert_eq!(
            masked("curl -H 'Authorization: Bearer abc123def456ghi'"),
            "curl -H 'Authorization: Bearer __SECRET_1__'"
        );
        assert_eq!(
            masked("export API_KEY=s3cr3t-value"),
            "export API_KEY=__SECRET_1__"
        );
        assert_eq!(
            masked(r#"{"client_secret": "zz9-plural-z", "name": "app"}"#),
            r#"{"client_secret": "__SECRET_1__", "name": "app"}"#
        );
        assert_eq!(
            masked("login --password hunter22 --user me"),
            "login --password __SECRET_1__ --user me"
        );
        assert_eq!(
            masked("DB_PASSWORD: 'p@ssw0rd!'"),
            "DB_PASSWORD: '__SECRET_1__'"
        );
    }

    #[test]
    fn hides_secrets_in_common_commands() {
        for (command, hidden) in [
            ("mysql -u root -phunter22 app", "hunter22"),
            ("mysqldump -h db -u me -pS3cret! app > dump.sql", "S3cret!"),
            ("sshpass -p 'hunter22' ssh me@host", "hunter22"),
            ("sshpass -phunter22 scp a b", "hunter22"),
            ("curl -u admin:hunter22 https://api.example.com", "hunter22"),
            ("curl --user 'admin:hunter22' https://x", "hunter22"),
            ("wget --http-password=hunter22 https://x/file", "hunter22"),
            ("docker login -u me -p hunter22 registry.io", "hunter22"),
            ("helm registry login ghcr.io -u me -p hunter22", "hunter22"),
            ("redis-cli -h cache -a hunter22 ping", "hunter22"),
            (
                "mongosh -u admin -p hunter22 --authenticationDatabase admin",
                "hunter22",
            ),
            ("ldapsearch -x -D cn=admin -w hunter22 -b dc=x", "hunter22"),
            ("sqlcmd -S db -U sa -P hunter22 -Q 'select 1'", "hunter22"),
            ("zip -P hunter22 -r out.zip docs", "hunter22"),
            ("7z a -phunter22 out.7z docs", "hunter22"),
            ("ssh-keygen -t ed25519 -N 'hunter22' -f key", "hunter22"),
            (
                "openssl enc -aes-256-cbc -pass pass:hunter22 -in a",
                "hunter22",
            ),
            ("openssl rsa -in k.pem -passin pass:hunter22", "hunter22"),
            ("smbclient //srv/share -U me%hunter22", "hunter22"),
            (
                "aws configure set aws_secret_access_key wJalrXUtnFEMIK7MDENG",
                "wJalrXUtnFEMIK7MDENG",
            ),
            ("gh secret set DEPLOY_KEY --body hunter22", "hunter22"),
            (
                "kubectl create secret generic db --from-literal=password=hunter22",
                "hunter22",
            ),
            ("vault login s.Ab12Cd34Ef56Gh78", "s.Ab12Cd34Ef56Gh78"),
            ("htpasswd -cb .htpasswd admin hunter22", "hunter22"),
            (
                "echo hunter22 | docker login -u me --password-stdin",
                "hunter22",
            ),
            ("echo 'hunter22' | sudo -S apt update", "hunter22"),
            ("echo me:hunter22 | sudo chpasswd", "me:hunter22"),
            ("chpasswd <<< 'me:hunter22'", "hunter22"),
            ("az login -u me@corp.com -p hunter22", "hunter22"),
            ("gpg --batch --passphrase hunter22 -d f.gpg", "hunter22"),
            (
                "rclone config create s3 --s3-secret-access-key=hunter22",
                "hunter22",
            ),
            (
                "curl -H 'X-Api-Key: abc123def456' https://x",
                "abc123def456",
            ),
            ("PGPASSWORD=hunter22 psql -h db", "hunter22"),
        ] {
            let out = masked(command);
            assert!(!out.contains(hidden), "{command} → {out}");
            assert!(out.contains("__SECRET_1__"), "{command} → {out}");
        }
    }

    #[test]
    fn leaves_lookalike_flags_alone() {
        for text in [
            // `-p` alone prompts; `-p name` is a database or port elsewhere.
            "mysql -u root -p",
            "mysql -u root -p app",
            "ssh -p 2222 me@host",
            "mkdir -p src/lib",
            "docker run -p 8080:80 nginx",
            "docker login -u me --password-stdin",
            "ssh-keygen -t ed25519 -N '' -f key",
            "openssl rsa -in k.pem -passin env:KEY_PASS",
            "curl -u admin https://x",
            "zip -r out.zip docs",
            "7z a out.7z docs",
            "vault login -method=github",
            "git push --force-with-lease",
            "npm test -- --passWithNoTests",
            "cat file | grep -p x",
            "ls; mysql -u me -p",
        ] {
            assert_eq!(masked(text), text);
        }
    }

    #[test]
    fn leaves_ordinary_text_alone() {
        for text in [
            "export API_KEY=$API_KEY",
            "token: ${{ secrets.GITHUB_TOKEN }}",
            "password: required",
            "git push origin main",
            "Password: ********",
            "the token is short: abc",
            "https://example.com/path@v2",
            "skip-tests and sk-short",
        ] {
            assert_eq!(masked(text), text);
        }
    }

    #[test]
    fn same_value_same_placeholder_across_requests() {
        let redactor = Arc::new(Redactor::new());
        let mut a = Masking::new(redactor.clone(), true, Vec::new(), Vec::new());
        let mut b = Masking::new(redactor, true, Vec::new(), Vec::new());
        let text = "TOKEN=first-secret OTHER_TOKEN=second-secret TOKEN2=first-secret";
        assert_eq!(
            a.mask(text),
            "TOKEN=__SECRET_1__ OTHER_TOKEN=__SECRET_2__ TOKEN2=__SECRET_1__"
        );
        assert_eq!(a.hidden(), 2);
        assert_eq!(b.mask("API_TOKEN=second-secret"), "API_TOKEN=__SECRET_2__");
        assert_eq!(b.hidden(), 1);
    }

    #[test]
    fn hides_the_users_values_and_patterns() {
        let patterns = compile(&["corp-[0-9]{4}".into(), r"pin=(\d+)".into()]).unwrap();
        let mut m = Masking::new(
            Arc::new(Redactor::new()),
            true,
            vec!["hunter2".into()],
            patterns,
        );
        assert_eq!(
            m.mask("mysql -p hunter2 # corp-1234 pin=9876"),
            "mysql -p __SECRET_1__ # __SECRET_2__ pin=__SECRET_3__"
        );
        assert!(
            compile(&["(".into()])
                .unwrap_err()
                .contains("isn't a valid pattern")
        );
    }

    fn hide_with(templates: &[&str], text: &str) -> String {
        let templates: Vec<String> = templates.iter().map(|t| t.to_string()).collect();
        let rules = compile_commands(&templates).unwrap();
        Masking::new(Arc::new(Redactor::new()), true, Vec::new(), rules).mask(text)
    }

    #[test]
    fn hides_secrets_in_the_users_commands() {
        for (template, command, expected) in [
            (
                "mytool login -k {secret}",
                "mytool --debug login -k abc123 --fast",
                "mytool --debug login -k __SECRET_1__ --fast",
            ),
            (
                "mytool login -k {secret}",
                "./bin/mytool login -k 'abc123'",
                "./bin/mytool login -k '__SECRET_1__'",
            ),
            (
                "deploy -p{secret}",
                "cd app && deploy -pxyz987 prod",
                "cd app && deploy -p__SECRET_1__ prod",
            ),
            (
                "acme --pin={secret}",
                "acme sync --pin=4321",
                "acme sync --pin=__SECRET_1__",
            ),
            (
                "backup-cli -u *:{secret}",
                "backup-cli -u me:hunter2 /",
                "backup-cli -u me:__SECRET_1__ /",
            ),
            (
                "htpasswd2 -b * * {secret}",
                "htpasswd2 -b f.db me hunter2",
                "htpasswd2 -b f.db me __SECRET_1__",
            ),
            (
                "MYAPP_PIN={secret}",
                "MYAPP_PIN=5555 ./run.sh",
                "MYAPP_PIN=__SECRET_1__ ./run.sh",
            ),
        ] {
            assert_eq!(hide_with(&[template], command), expected, "{template}");
        }
    }

    #[test]
    fn the_users_commands_stay_in_their_place() {
        let templates = ["mytool login -k {secret}"];
        for text in [
            "mytool -k abc123 login",
            "othertool login -k abc123",
            "mytoolbox login -k abc123",
            "mytool login | grep -k abc123",
            "mytool login -k $KEY",
        ] {
            assert_eq!(hide_with(&templates, text), text);
        }
    }

    #[test]
    fn explains_bad_templates() {
        for (template, message) in [
            ("mytool login", "needs {secret} once"),
            ("mytool -a {secret} -b {secret}", "needs {secret} once"),
            ("{secret}", "should start with the command's name"),
            ("* -p {secret}", "should start with the command's name"),
            ("-p {secret} mytool", "should start with the command's name"),
        ] {
            let error = compile_command(template).unwrap_err();
            assert!(error.contains(message), "{template}: {error}");
        }
    }

    #[test]
    fn round_trips() {
        let mut m = masking();
        let text = "export API_KEY=s3cr3t-value && curl -u me:pw12345678@x";
        let hidden = m.mask(text);
        assert!(!hidden.contains("s3cr3t-value"));
        assert_eq!(m.unmask(&hidden), text);
        assert_eq!(m.unmask("__SECRET_99__ stays"), "__SECRET_99__ stays");
    }

    #[test]
    fn escapes_values_put_back_into_json() {
        let mut m = Masking::new(
            Arc::new(Redactor::new()),
            true,
            vec![r#"a"b\c"#.into()],
            Vec::new(),
        );
        m.mask(r#"PASS=a"b\c"#);
        let json = m.unmask_json(r#"{"command": "login __SECRET_1__"}"#);
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed["command"], r#"login a"b\c"#);
    }

    #[test]
    fn stream_waits_for_split_placeholders() {
        let mut m = masking();
        m.mask("TOKEN=abcdef123");
        let mut s = m.stream();
        let pieces = [
            "Run `export TOKEN=__SEC",
            "RET_",
            "1_",
            "_` then",
            " use __SECRET_1__",
            "_x_",
        ];
        let out: String = pieces.iter().map(|p| s.feed(p)).collect::<String>() + &s.finish();
        assert_eq!(out, "Run `export TOKEN=abcdef123` then use abcdef123_x_");
        // Nothing held back once it can't be a placeholder.
        assert_eq!(s.feed("snake_case "), "snake_case ");
    }

    #[test]
    fn off_changes_nothing() {
        let mut m = Masking::off(Arc::new(Redactor::new()));
        assert_eq!(m.mask("API_KEY=s3cr3t-value"), "API_KEY=s3cr3t-value");
        assert_eq!(m.hidden(), 0);
    }
}
