//! Fingerprints and deterministic ids. The only place memory text is hashed.
//!
//! A fingerprint is a lookup, never a similarity: same tidied text gives the same
//! code, and anything else needs a different mechanism (the classifier).

use serde_json::Value;
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

/// NFKC, lowercase, every run of non-alphanumerics becomes one space, trimmed.
pub fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut pending_space = false;
    for c in text.nfkc().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() {
            if pending_space && !out.is_empty() {
                out.push(' ');
            }
            pending_space = false;
            out.push(c);
        } else {
            pending_space = true;
        }
    }
    out
}

/// `sha256` of the parts joined by NUL, so `("ab","c")` and `("a","bc")` differ.
pub fn sha256_hex(parts: &[&str]) -> String {
    let mut hasher = Sha256::new();
    for (i, part) in parts.iter().enumerate() {
        if i > 0 {
            hasher.update([0u8]);
        }
        hasher.update(part.as_bytes());
    }
    hex(&hasher.finalize())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Fingerprint of a whole memory: its normalized title and normalized lines.
pub fn memory_fingerprint(title: &str, lines: &[String]) -> String {
    let normalized: Vec<String> = lines.iter().map(|l| normalize(l)).collect();
    sha256_hex(&[&normalize(title), &normalized.join("\n")])
}

/// Fingerprint of one line, used to merge without a model call.
pub fn line_fingerprint(line: &str) -> String {
    sha256_hex(&[&normalize(line)])
}

/// `prefix_` plus the first 16 bytes of `sha256(parts joined by NUL)`.
/// The same inputs always give the same id, so writing twice is idempotent.
pub fn id_for(prefix: &str, parts: &[&str]) -> String {
    let full = sha256_hex(parts);
    format!("{prefix}_{}", &full[..32])
}

/// Identity of one event. When the runtime named the action (a tool call id and
/// a target) the id ignores timestamps and content, so two reports of one action
/// agree. Otherwise it is a digest of the content. The kind prefix keeps the two
/// value spaces apart.
pub fn event_fingerprint(
    session: &str,
    action: &str,
    target: Option<&str>,
    tool_call_id: Option<&str>,
    content: &str,
) -> String {
    match (
        tool_call_id.filter(|s| !s.is_empty()),
        target.filter(|s| !s.is_empty()),
    ) {
        (Some(call), Some(target)) => {
            sha256_hex(&["call", session, &action.trim().to_lowercase(), target, call])
        }
        _ => sha256_hex(&["content", content]),
    }
}

/// Fingerprint of a whole chat from each event's logical key and revision hash, in order.
pub fn chat_fingerprint(events: &[(String, String)]) -> String {
    let joined: Vec<String> = events.iter().map(|(k, r)| format!("{k}:{r}")).collect();
    sha256_hex(&["chat", &joined.join("\n")])
}

/// JSON with every object's keys sorted, so equal values always serialize equally.
pub fn canonical_json(value: &Value) -> String {
    let mut out = String::new();
    write_canonical(value, &mut out);
    out
}

fn write_canonical(value: &Value, out: &mut String) {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            out.push('{');
            for (i, key) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(key).unwrap_or_default());
                out.push(':');
                write_canonical(&map[*key], out);
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_canonical(item, out);
            }
            out.push(']');
        }
        other => out.push_str(&serde_json::to_string(other).unwrap_or_default()),
    }
}
