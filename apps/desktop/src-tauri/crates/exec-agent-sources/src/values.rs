//! Small readers for the loosely typed JSON that agent session files contain.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use chrono::DateTime;
use serde_json::Value;

use crate::limits::normalize_epoch_ms;

/// Longest tool-input summary kept on an event. Inputs can be whole files.
const MAX_SUMMARY_CHARS: usize = 200;

/// Largest per-session metadata file (`state.json`, `summary.json`) that is read.
const MAX_METADATA_BYTES: u64 = 1024 * 1024;

/// A small JSON metadata file, or `None` when it is missing, too large or not JSON.
/// These sit beside a session and are optional context, so a bad one never fails a scan.
pub fn read_json_file(path: &Path) -> Option<Value> {
    if !std::fs::symlink_metadata(path).ok()?.file_type().is_file() {
        return None;
    }
    let mut text = String::new();
    File::open(path)
        .ok()?
        .take(MAX_METADATA_BYTES + 1)
        .read_to_string(&mut text)
        .ok()?;
    if text.len() as u64 > MAX_METADATA_BYTES {
        return None;
    }
    serde_json::from_str(&text).ok()
}

/// Epoch milliseconds for a record timestamp: RFC 3339 text, or a number in seconds or
/// milliseconds (whole or fractional). `0` when it is missing or unreadable.
pub fn timestamp_ms(value: Option<&Value>) -> i64 {
    match value {
        Some(Value::String(text)) => DateTime::parse_from_rfc3339(text)
            .map(|parsed| parsed.timestamp_millis())
            .unwrap_or(0),
        Some(Value::Number(number)) => match number.as_i64() {
            Some(whole) => normalize_epoch_ms(whole),
            None => number.as_f64().map_or(0, seconds_or_millis_to_ms),
        },
        _ => 0,
    }
}

fn seconds_or_millis_to_ms(raw: f64) -> i64 {
    if raw > 0.0 && raw < 100_000_000_000.0 {
        (raw * 1000.0).round() as i64
    } else {
        raw as i64
    }
}

/// The arguments most tools name their target by, most telling first. Agents that keep
/// tool calls in a database select these same keys, so both read one list.
pub const TOOL_TARGET_KEYS: [&str; 13] = [
    "command",
    "cmd",
    "file_path",
    "filePath",
    "path",
    "pattern",
    "query",
    "url",
    "description",
    "prompt",
    "glob_pattern",
    "target_file",
    "target_directory",
];

/// One line saying what a tool was asked to do, from its target argument. `None` when the
/// input has no such argument.
pub fn tool_input_summary(input: &Value) -> Option<String> {
    let text = match input {
        Value::String(text) => text.as_str(),
        Value::Object(fields) => TOOL_TARGET_KEYS
            .iter()
            .find_map(|key| fields.get(*key).and_then(Value::as_str))?,
        _ => return None,
    };
    let first_line = text.lines().next().unwrap_or("").trim();
    (!first_line.is_empty()).then(|| truncate_chars(first_line, MAX_SUMMARY_CHARS))
}

/// `text` with its `%XX` escapes turned back into the bytes they stand for. A malformed
/// escape is left as written.
pub fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let escaped = (bytes[index] == b'%')
            .then(|| bytes.get(index + 1..index + 3))
            .flatten()
            .and_then(|hex| std::str::from_utf8(hex).ok())
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        match escaped {
            Some(byte) => {
                decoded.push(byte);
                index += 3;
            }
            None => {
                decoded.push(bytes[index]);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

/// The request a person typed, from the `<user_query>` wrapper Cursor and Grok put around
/// it. Text with no wrapper is kept unless it opens with a tag, which marks context the
/// agent attached (skills, workspace info) and not something a person wrote.
pub fn unwrap_user_query(text: &str) -> Option<String> {
    const OPEN: &str = "<user_query>";
    if let Some(start) = text.find(OPEN) {
        let inner = &text[start + OPEN.len()..];
        let end = inner.find("</user_query>").unwrap_or(inner.len());
        return Some(inner[..end].trim().to_string());
    }
    (!text.trim_start().starts_with('<')).then(|| text.to_string())
}

/// At most `max` characters, never splitting one.
pub fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_text_and_numeric_timestamps_as_milliseconds() {
        assert_eq!(
            timestamp_ms(Some(&json!("2026-10-18T18:48:53.791Z"))),
            1_792_349_333_791
        );
        assert_eq!(timestamp_ms(Some(&json!(1_792_349_333))), 1_792_349_333_000);
        assert_eq!(
            timestamp_ms(Some(&json!(1_792_349_333_791_i64))),
            1_792_349_333_791
        );
        assert_eq!(
            timestamp_ms(Some(&json!(1_790_616_203.393_54))),
            1_790_616_203_394
        );
        assert_eq!(timestamp_ms(Some(&json!("yesterday"))), 0);
        assert_eq!(timestamp_ms(None), 0);
    }

    #[test]
    fn summarises_a_tool_input_by_its_target() {
        assert_eq!(
            tool_input_summary(&json!({"file_path": "/a/b.rs", "limit": 5})).as_deref(),
            Some("/a/b.rs")
        );
        assert_eq!(
            tool_input_summary(&json!({"command": "ls -la\nsecond line"})).as_deref(),
            Some("ls -la")
        );
        assert_eq!(
            tool_input_summary(&json!({"filePath": "/a/c.rs"})).as_deref(),
            Some("/a/c.rs")
        );
        assert_eq!(tool_input_summary(&json!({"todos": []})), None);
        assert_eq!(
            tool_input_summary(&json!("raw text")).as_deref(),
            Some("raw text")
        );
    }

    /// Argument shapes copied from the agents' own tool definitions and transcripts:
    /// Grok's `read_file` and `list_dir`, Cursor's `Glob`. Without these keys the call is
    /// recorded as a bare tool name with nothing saying what it touched.
    #[test]
    fn summarises_the_target_arguments_grok_and_cursor_use() {
        assert_eq!(
            tool_input_summary(&json!({"target_file": "/a/README.md", "limit": 5})).as_deref(),
            Some("/a/README.md")
        );
        assert_eq!(
            tool_input_summary(&json!({"target_directory": "/a/src"})).as_deref(),
            Some("/a/src")
        );
        assert_eq!(
            tool_input_summary(&json!({"glob_pattern": "**/*.rs", "target_directory": "/a"}))
                .as_deref(),
            Some("**/*.rs"),
            "a search names what it looks for before where it looks"
        );
    }

    #[test]
    fn a_metadata_file_is_read_only_when_it_is_small_valid_json() {
        let dir = tempfile::tempdir().unwrap();
        let good = dir.path().join("good.json");
        std::fs::write(&good, r#"{"cwd":"/a"}"#).unwrap();
        assert_eq!(read_json_file(&good).unwrap()["cwd"], "/a");

        let bad = dir.path().join("bad.json");
        std::fs::write(&bad, "not json").unwrap();
        assert!(read_json_file(&bad).is_none());

        let huge = dir.path().join("huge.json");
        std::fs::write(
            &huge,
            format!("\"{}\"", "x".repeat(MAX_METADATA_BYTES as usize)),
        )
        .unwrap();
        assert!(read_json_file(&huge).is_none());
        assert!(read_json_file(&dir.path().join("missing.json")).is_none());
    }

    #[test]
    fn decodes_percent_escapes_and_leaves_the_rest() {
        assert_eq!(
            percent_decode("%2FUsers%2Fme%2FRepo%27s"),
            "/Users/me/Repo's"
        );
        assert_eq!(percent_decode("plain-name"), "plain-name");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz"), "%zz");
    }

    #[test]
    fn the_request_is_what_sits_inside_the_user_query_wrapper() {
        let wrapped = "<timestamp>Friday</timestamp>\n<user_query>\nfix it\n</user_query>";
        assert_eq!(unwrap_user_query(wrapped).as_deref(), Some("fix it"));
        assert_eq!(
            unwrap_user_query("plain request").as_deref(),
            Some("plain request")
        );
        assert_eq!(
            unwrap_user_query("<user_info>\nOS: macos\n</user_info>"),
            None
        );
    }

    #[test]
    fn a_long_summary_is_cut_on_a_character_boundary() {
        let long = "é".repeat(MAX_SUMMARY_CHARS + 50);
        let summary = tool_input_summary(&json!({ "command": long })).unwrap();
        assert_eq!(summary.chars().count(), MAX_SUMMARY_CHARS);
    }
}
