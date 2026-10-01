//! Field decoding shared by Pi message record shapes.

use chrono::DateTime;
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub(super) struct PiRecord {
    pub id: Option<String>,
    pub timestamp: Option<serde_json::Value>,
    pub role: Option<String>,
    pub content: Option<serde_json::Value>,
    pub tool_result: Option<String>,
}

pub(super) fn parse_ts(val: Option<&serde_json::Value>) -> i64 {
    match val {
        Some(serde_json::Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                crate::limits::normalize_epoch_ms(i)
            } else if let Some(f) = n.as_f64() {
                crate::limits::normalize_epoch_ms(f as i64)
            } else {
                0
            }
        }
        Some(serde_json::Value::String(s)) => DateTime::parse_from_rfc3339(s)
            .ok()
            .map(|dt| dt.timestamp_millis())
            .unwrap_or(0),
        _ => 0,
    }
}

pub(super) fn extract_text_content(
    val: &serde_json::Value,
) -> (Option<String>, Option<String>, bool) {
    match val {
        serde_json::Value::String(s) => (Some(s.clone()), None, false),
        serde_json::Value::Array(arr) => {
            let mut text_parts = Vec::new();
            let mut tool_name = None;
            let mut is_error = false;
            for item in arr {
                let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if kind == "text" {
                    if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                        text_parts.push(t.to_string());
                    }
                } else if kind == "toolCall" {
                    if tool_name.is_none() {
                        tool_name = item.get("name").and_then(|v| v.as_str()).map(String::from);
                    }
                    if let Some(args) = item.get("arguments") {
                        let name_str = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        text_parts.push(format!("[tool: {name_str}] {args}"));
                    }
                } else if kind == "toolResult" {
                    if let Some(c) = item.get("content") {
                        let (res, _, err) = extract_text_content(c);
                        if let Some(r) = res {
                            text_parts.push(r);
                        }
                        if err {
                            is_error = true;
                        }
                    }
                    if item
                        .get("isError")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false)
                    {
                        is_error = true;
                    }
                }
            }
            let combined = if text_parts.is_empty() {
                None
            } else {
                Some(text_parts.join("\n"))
            };
            (combined, tool_name, is_error)
        }
        _ => (None, None, false),
    }
}
