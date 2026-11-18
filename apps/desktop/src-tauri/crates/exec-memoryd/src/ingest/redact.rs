//! Secret scrubbing, path relativization, and size bounding for ingest events.

use regex::{Regex, RegexSet};
use std::sync::OnceLock;

pub const MAX_EVENT_BYTES: usize = 1_048_576; // 1 MB
const REDACTED: &str = "[REDACTED]";

pub struct RedactionResult {
    pub content: String,
    pub was_truncated: bool,
}

/// The fixed secret patterns, in replacement order. Order is part of the redaction contract.
const SECRET_PATTERN_SOURCES: [&str; 10] = [
    // Private keys (PEM)
    r"(?s)-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----",
    // Authorization headers (Bearer / Basic)
    r"(?i)bearer\s+[A-Za-z0-9._~\+\/-]+=*",
    r"(?i)basic\s+[A-Za-z0-9\+\/=]{10,}",
    // Common API key prefixes
    r"sk-[A-Za-z0-9_-]{20,}",
    r"ghp_[A-Za-z0-9]{36,}",
    r"gho_[A-Za-z0-9]{36,}",
    r"xoxb-[0-9]{10,}-[0-9]{10,}-[A-Za-z0-9]+",
    r"AKIA[0-9A-Z]{16}",
    // Key-value secret assignments in configs/env/json
    r#"(?i)("?(?:api[_-]?key|secret|password|access[_-]?token)"?\s*[:=]\s*)"[^"]{8,}""#,
    r#"(?i)('?(?:api[_-]?key|secret|password|access[_-]?token)'?\s*[:=]\s*)'[^']{8,}'"#,
];

struct SecretPatterns {
    /// Applied one after another, in order.
    each: Vec<Regex>,
    /// One pass over the text that says whether any pattern in `each` could change it.
    any: RegexSet,
}

static SECRET_PATTERNS: OnceLock<SecretPatterns> = OnceLock::new();

fn get_secret_patterns() -> &'static SecretPatterns {
    SECRET_PATTERNS.get_or_init(|| SecretPatterns {
        each: SECRET_PATTERN_SOURCES
            .iter()
            .map(|source| Regex::new(source).unwrap())
            .collect(),
        any: RegexSet::new(SECRET_PATTERN_SOURCES).unwrap(),
    })
}

static ASSIGNED_SECRET: OnceLock<Regex> = OnceLock::new();

/// Unquoted or quoted `name = value` assignments. Group 1 is the value.
fn assigned_secret() -> &'static Regex {
    ASSIGNED_SECRET.get_or_init(|| {
        Regex::new(
            r#"(?i)(?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*["'`]?([^"'`,\s]+)"#,
        )
        .unwrap()
    })
}

/// Values shorter than this are ordinary words ("token=expired"), not secrets.
const MIN_SWEPT_VALUE_LEN: usize = 8;

/// Largest char boundary at or below `limit`.
fn floor_boundary(text: &str, limit: usize) -> usize {
    let mut end = limit.min(text.len());
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    end
}

/// Scrub secrets and relativize user home directories from content.
pub fn scrub_secrets(
    raw: &str,
    home_dir: Option<&str>,
    workspace_root: Option<&str>,
) -> RedactionResult {
    let mut content = raw.to_string();

    // Replace workspace root with relative prefix if provided
    if let Some(ws) = workspace_root {
        if !ws.is_empty() && content.contains(ws) {
            content = content.replace(ws, ".");
        }
    }

    // Replace home directory with ~
    if let Some(home) = home_dir {
        if !home.is_empty() && content.contains(home) {
            content = content.replace(home, "~");
        }
    }

    // Remember every assigned value first, so a bare copy of it elsewhere in
    // the same text (agents quote `token=abc...` and later mention `abc...`)
    // is removed as well.
    let assigned: Vec<String> = assigned_secret()
        .captures_iter(&content)
        .filter_map(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .filter(|v| v.len() >= MIN_SWEPT_VALUE_LEN && v != REDACTED)
        .collect();

    // When nothing matches, every sequential replacement below would be a no-op, so skipping the
    // loop is identical. When anything matches, the full ordered loop runs unchanged.
    let patterns = get_secret_patterns();
    if patterns.any.is_match(&content) {
        for pattern in &patterns.each {
            content = pattern.replace_all(&content, REDACTED).to_string();
        }
    }

    content = assigned_secret()
        .replace_all(&content, |caps: &regex::Captures| {
            let whole = caps.get(0).expect("group 0");
            let value = caps.get(1).expect("group 1");
            if value.as_str().len() < MIN_SWEPT_VALUE_LEN || value.as_str() == REDACTED {
                return whole.as_str().to_string();
            }
            let prefix_len = value.start() - whole.start();
            format!("{}{}", &whole.as_str()[..prefix_len], REDACTED)
        })
        .to_string();

    for secret in &assigned {
        content = content.replace(secret.as_str(), REDACTED);
    }

    // Truncate last, so a secret cut by the limit can never leave a readable prefix.
    let was_truncated = content.len() > MAX_EVENT_BYTES;
    if was_truncated {
        let end = floor_boundary(&content, MAX_EVENT_BYTES);
        content.truncate(end);
        content.push_str("\n...[TRUNCATED]");
    }

    RedactionResult {
        content,
        was_truncated,
    }
}

#[cfg(test)]
#[path = "redact_parity_tests.rs"]
mod parity_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_scrub_tokens_and_keys() {
        let text = "My key is sk-1234567890abcdef1234567890 and Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9";
        let res = scrub_secrets(text, None, None);
        assert!(!res.content.contains("sk-1234567890abcdef1234567890"));
        assert!(!res.content.contains("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"));
        assert!(res.content.contains(REDACTED));
    }

    #[test]
    fn test_relativize_home() {
        let text = "Error in /Users/johndoe/project/file.rs";
        let res = scrub_secrets(text, Some("/Users/johndoe"), None);
        assert_eq!(res.content, "Error in ~/project/file.rs");
    }

    #[test]
    fn test_truncation() {
        let big = "a".repeat(MAX_EVENT_BYTES + 50);
        let res = scrub_secrets(&big, None, None);
        assert!(res.was_truncated);
        assert!(res.content.ends_with("[TRUNCATED]"));
    }

    #[test]
    fn unquoted_assignment_and_repeated_value_are_redacted() {
        let text = "export password=hunter2hunter2 then later I typed hunter2hunter2 again";
        let res = scrub_secrets(text, None, None);
        assert!(
            !res.content.contains("hunter2hunter2"),
            "got: {}",
            res.content
        );
        assert!(res.content.contains("password=[REDACTED]"));
    }

    #[test]
    fn secret_at_the_truncation_limit_leaves_no_readable_prefix() {
        let mut text = "x".repeat(MAX_EVENT_BYTES - 12);
        text.push_str(" password=hunter2hunter2hunter2 tail");
        let res = scrub_secrets(&text, None, None);
        assert!(!res.content.contains("password=hu"), "prefix leaked");
    }

    #[test]
    fn short_values_are_not_swept() {
        let res = scrub_secrets("token=expired and the token expired", None, None);
        assert!(res.content.contains("token=expired"));
        assert!(res.content.contains("the token expired"));
    }

    #[test]
    fn truncation_never_splits_a_multibyte_character() {
        let big = "€".repeat(MAX_EVENT_BYTES);
        let res = scrub_secrets(&big, None, None);
        assert!(res.was_truncated);
        assert!(res.content.ends_with("[TRUNCATED]"));
    }
}
