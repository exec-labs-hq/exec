use std::path::PathBuf;

use serde_json::Value;

/// Characters kept from one record's narrative.
pub const MAX_NARRATIVE_CHARS: usize = 2_000;

/// Content parts inspected inside one message.
pub const MAX_CONTENT_PARTS: usize = 32;

/// A non-empty string field, bounded so a hostile file cannot hand back a
/// megabyte through a field the adapter expected to be short.
pub fn string_field(record: &Value, key: &str) -> Option<String> {
    let value = record.get(key)?.as_str()?;
    (!value.is_empty() && value.len() <= 4096).then(|| value.to_string())
}

/// An absolute path field. Relative paths are refused rather than resolved.
pub fn path_field(record: &Value, key: &str) -> Option<PathBuf> {
    let value = string_field(record, key)?;
    let path = PathBuf::from(value);
    path.is_absolute().then_some(path)
}

/// An RFC 3339 timestamp field, as seconds since the Unix epoch.
pub fn timestamp_field(record: &Value, key: &str) -> Option<i64> {
    let value = record.get(key)?.as_str()?;
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|parsed| parsed.timestamp())
}

pub fn role_message_text(message: &Value, roles: &[&str]) -> Option<String> {
    let role = message.get("role").and_then(Value::as_str)?;
    if !roles.contains(&role) {
        return None;
    }
    let content = message.get("content")?;
    let mut collected = String::new();
    let mut push = |text: &str| {
        if collected.len() + text.len() > MAX_NARRATIVE_CHARS {
            return;
        }
        if !collected.is_empty() {
            collected.push(' ');
        }
        collected.push_str(text);
    };

    match content {
        Value::String(text) => push(text),
        Value::Array(parts) => {
            for part in parts.iter().take(MAX_CONTENT_PARTS) {
                let kind = part.get("type").and_then(Value::as_str).unwrap_or("");
                if !matches!(kind, "text" | "input_text" | "output_text" | "") {
                    continue;
                }
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    push(text);
                }
            }
        }
        _ => return None,
    }
    let trimmed = collected.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// Whether some text is plausibly something a person typed.
pub fn is_authored_prompt(text: &str) -> bool {
    let trimmed = text.trim_start();
    if trimmed.is_empty() || trimmed.starts_with('<') {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("# exec - agent guide")
        || lower.starts_with("# agents")
        || lower.starts_with("# system")
        || lower.starts_with("# instructions")
    {
        return false;
    }
    true
}

/// The first text part of a role-shaped message, when it reads as authored.
pub fn authored_user_text(message: &Value) -> Option<String> {
    let text = role_message_text(message, &["user"])?;
    is_authored_prompt(&text).then_some(text)
}

pub fn has_type(record: &Value, expected: &str) -> bool {
    record.get("type").and_then(Value::as_str) == Some(expected)
}

/// A JSONL transcript that is not one of the sidecars vendors keep beside it.
pub fn is_jsonl_transcript(file_name: &str) -> bool {
    file_name.ends_with(".jsonl") && !file_name.contains(".settings.")
}
