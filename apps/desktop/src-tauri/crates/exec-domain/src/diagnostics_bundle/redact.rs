//! Redact decoded text before it is serialized into a shareable diagnostic record.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

const REDACTED: &str = "<redacted>";

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("diagnostic redaction pattern compiles")
}

static ASSIGNMENT: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"(?i)\b([a-z_][a-z0-9_.-]*)(?:\\?["'])?[ \t]*[:=][ \t]*"#));
static PRIVATE_KEY: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|\z)",
    )
});
static TEXT_RULES: LazyLock<[(Regex, &str); 8]> = LazyLock::new(|| {
    [
        (
            pattern(r"(?i)bearer[ \t]+[A-Za-z0-9._~+/=-]{8,}"),
            "Bearer <redacted>",
        ),
        (
            pattern(r"(?i)basic[ \t]+[A-Za-z0-9+/=]{12,}"),
            "Basic <redacted>",
        ),
        (
            pattern(r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"),
            "<redacted-jwt>",
        ),
        (
            pattern(
                r"\b(?:(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})",
            ),
            "<redacted-key>",
        ),
        (pattern(r"(://)[^/\s:@]+:[^/\s@]+@"), "${1}<redacted>@"),
        (
            pattern(r#"(?i)([?&](?:token|access_token|key|code|signature|sig)=)[^&#\s"']+"#),
            "${1}<redacted>",
        ),
        (
            pattern(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}"),
            "<email>",
        ),
        (pattern(r#"/(Users|home)/[^/\s"'\\]+"#), "/${1}/<user>"),
    ]
});

fn normalized_key(key: &str) -> String {
    key.bytes()
        .filter(u8::is_ascii_alphanumeric)
        .map(|byte| char::from(byte.to_ascii_lowercase()))
        .collect()
}

fn secret_key(key: &str) -> bool {
    [
        "apikey",
        "token",
        "secret",
        "password",
        "passwd",
        "authorization",
        "cookie",
        "privatekey",
        "signature",
        "crashreporterkey",
        "deviceidentifier",
        "serialnumber",
    ]
    .iter()
    .any(|suffix| key.ends_with(suffix))
}

fn line_end(value: &str) -> usize {
    value.find(['\r', '\n']).unwrap_or(value.len())
}

fn quoted_end(value: &str, quote: u8) -> Option<usize> {
    let mut escaped = false;
    for (index, byte) in value.bytes().enumerate() {
        if escaped {
            escaped = false;
        } else if byte == b'\\' {
            escaped = true;
        } else if byte == quote {
            return Some(index);
        }
    }
    None
}

fn redact_assignments(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(captures) = ASSIGNMENT.captures(rest) {
        let key = normalized_key(&captures[1]);
        let end = captures.get(0).expect("whole assignment match").end();
        output.push_str(&rest[..end]);
        rest = &rest[end..];
        if !secret_key(&key) || rest.starts_with(REDACTED) {
            continue;
        }
        if key.ends_with("cookie") || key.ends_with("authorization") {
            output.push_str(REDACTED);
            rest = &rest[line_end(rest)..];
        } else if let Some(quote @ (b'\'' | b'"')) = rest.as_bytes().first().copied() {
            output.push(char::from(quote));
            output.push_str(REDACTED);
            let value = &rest[1..];
            rest = quoted_end(value, quote).map_or("", |end| &value[end..]);
        } else {
            output.push_str(REDACTED);
            // Nested escaped quotations have no unambiguous closing delimiter in free-form text.
            let end = if rest.starts_with(r#"\""#) || rest.starts_with(r"\'") {
                line_end(rest)
            } else {
                rest.find(|ch: char| ch.is_whitespace() || ",;}&".contains(ch))
                    .unwrap_or(rest.len())
            };
            rest = &rest[end..];
        }
    }
    output.push_str(rest);
    output
}

pub fn redact(text: &str) -> String {
    let without_keys = PRIVATE_KEY.replace_all(text, REDACTED);
    let mut out = redact_assignments(&without_keys);
    for (regex, replacement) in TEXT_RULES.iter() {
        if let std::borrow::Cow::Owned(next) = regex.replace_all(&out, *replacement) {
            out = next;
        }
    }
    out
}

pub(super) fn redact_value(value: &mut Value) {
    match value {
        Value::String(text) => *text = redact(text),
        Value::Array(items) => items.iter_mut().for_each(redact_value),
        Value::Object(fields) => {
            *fields = std::mem::take(fields)
                .into_iter()
                .map(|(name, mut value)| {
                    if secret_key(&normalized_key(&name)) && !value.is_null() {
                        value = Value::String(REDACTED.into());
                    } else {
                        redact_value(&mut value);
                    }
                    (redact(&name), value)
                })
                .collect();
        }
        _ => {}
    }
}

#[cfg(test)]
#[path = "redact_tests.rs"]
mod tests;
