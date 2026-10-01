//! Field decoding shared by Codex rollout record shapes.

use chrono::DateTime;
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub(super) struct CodexRecord {
    pub id: Option<String>,
    pub timestamp: Option<serde_json::Value>,
    pub r#type: Option<String>,
    pub role: Option<String>,
    pub text: Option<String>,
    pub tool_name: Option<String>,
    pub tool_result: Option<String>,
    pub outcome: Option<String>,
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

pub(super) fn extract_text_blocks(val: Option<&serde_json::Value>) -> Option<String> {
    match val {
        Some(serde_json::Value::String(s)) => Some(s.clone()),
        Some(serde_json::Value::Array(arr)) => {
            let mut parts = Vec::new();
            for item in arr {
                if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                    parts.push(t.to_string());
                }
            }
            if parts.is_empty() {
                None
            } else {
                Some(parts.join("\n"))
            }
        }
        _ => None,
    }
}
