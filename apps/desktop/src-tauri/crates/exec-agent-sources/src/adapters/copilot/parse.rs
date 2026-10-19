//! Parsing for GitHub Copilot events.jsonl.

use chrono::DateTime;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

use super::identity::{make_logical_key, HARNESS_ID};
use crate::contracts::{NormalizedEvent, NormalizedTrajectory, SourceError};
use crate::coverage::SourceCoverage;
use crate::jsonl::for_each_json_line;

#[derive(Debug, Deserialize)]
pub struct CopilotRecord {
    pub id: Option<String>,
    pub timestamp: Option<Value>,
    pub r#type: Option<String>,
    pub data: Option<Value>,
}

struct MappedEvent {
    event_kind: String,
    role: Option<String>,
    tool_name: Option<String>,
    content: Option<String>,
    result_summary: Option<String>,
}

pub fn parse_copilot_file(
    path: &Path,
    session_id: &str,
    start_offset: u64,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    let mut events = Vec::new();
    let mut sequence: u32 = 0;
    let mut started_at: i64 = 0;
    let mut ended_at: Option<i64> = None;
    let mut title = format!("Copilot session {session_id}");
    let mut tool_names = HashMap::new();
    let mut workspace_paths: Vec<String> = Vec::new();

    let current_offset = for_each_json_line(path, start_offset, |line_offset, raw| {
        let Ok(rec) = serde_json::from_value::<CopilotRecord>(raw.clone()) else {
            return;
        };
        let Some(event_type) = rec.r#type.as_deref() else {
            return;
        };
        let data = rec.data.as_ref().unwrap_or(&Value::Null);
        if event_type == "session.start" {
            add_session_folders(data, &mut workspace_paths);
            return;
        }
        let Some(mapped) = map_event(event_type, data, &mut tool_names) else {
            return;
        };
        let ts = timestamp_from_value(rec.timestamp.as_ref());
        if started_at == 0 && ts > 0 {
            started_at = ts;
        }
        if ts > 0 {
            ended_at = Some(ts);
        }

        if mapped.role.as_deref() == Some("user") && title.starts_with("Copilot session") {
            if let Some(value) = &mapped.content {
                let first = value.lines().next().unwrap_or("").trim();
                if !first.is_empty() {
                    title = first.chars().take(80).collect();
                }
            }
        }

        sequence += 1;
        let ev_id = rec.id.unwrap_or_else(|| format!("o{line_offset}"));
        events.push(NormalizedEvent {
            logical_key: make_logical_key(session_id, &ev_id),
            sequence,
            occurred_at: ts,
            event_kind: mapped.event_kind,
            role: mapped.role,
            tool_name: mapped.tool_name,
            visible_content: mapped.content,
            result_summary: mapped.result_summary,
            outcome: None,
            metadata_json: None,
            truncated: false,
        });
    })?;

    Ok((
        NormalizedTrajectory {
            harness_id: HARNESS_ID.into(),
            native_session_id: session_id.into(),
            project_hint: workspace_paths.first().cloned(),
            workspace_paths,
            started_at,
            ended_at,
            outcome: "unknown".into(),
            coverage: SourceCoverage::Complete,
            title,
            events,
        },
        current_offset,
    ))
}

/// The folders a session ran in, from `session.start`'s `context`: the working folder
/// first, then the git root when it is a different folder.
fn add_session_folders(start: &Value, paths: &mut Vec<String>) {
    for field in ["cwd", "gitRoot"] {
        let Some(path) = start
            .pointer(&format!("/context/{field}"))
            .and_then(Value::as_str)
        else {
            continue;
        };
        if !path.is_empty() && !paths.iter().any(|known| known == path) {
            paths.push(path.to_string());
        }
    }
}

fn map_event(
    event_type: &str,
    data: &Value,
    tool_names: &mut HashMap<String, String>,
) -> Option<MappedEvent> {
    if matches!(
        event_type,
        "tool.execution_start" | "external_tool.requested"
    ) {
        let tool_name = data
            .get("toolName")
            .or_else(|| data.get("name"))
            .and_then(Value::as_str)?
            .to_string();
        if let Some(call_id) = data.get("toolCallId").and_then(Value::as_str) {
            tool_names.insert(call_id.to_string(), tool_name.clone());
        }
        let summary = data
            .get("arguments")
            .map(compact_value)
            .map(|arguments| format!("[tool: {tool_name}] {arguments}"));
        return Some(MappedEvent {
            event_kind: "tool_use".into(),
            role: Some("assistant".into()),
            tool_name: Some(tool_name),
            content: summary,
            result_summary: None,
        });
    }

    if matches!(
        event_type,
        "tool.execution_complete" | "external_tool.completed"
    ) {
        let tool_name = data
            .get("toolName")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| {
                data.get("toolCallId")
                    .and_then(Value::as_str)
                    .and_then(|call_id| tool_names.get(call_id).cloned())
            });
        let result = data
            .get("result")
            .or_else(|| data.get("output"))
            .and_then(text_from_value);
        return Some(MappedEvent {
            event_kind: "tool_result".into(),
            role: Some("tool".into()),
            tool_name,
            content: None,
            result_summary: result,
        });
    }

    // `system.message` is Copilot's own prompt and `model.*` are its internal calls to small
    // models (session titles, frustration checks). Neither was said in the conversation.
    if event_type == "system.message" || event_type.starts_with("model.") {
        return None;
    }
    let (event_kind, role, content) = match event_type {
        "user.message" => ("user", Some("user".to_string()), content_from_data(data)),
        "assistant.message" => (
            "assistant",
            Some("assistant".to_string()),
            content_from_data(data),
        ),
        _ => {
            // Older flat rows name the speaker in `role`. Only the two real speakers count.
            let message = data.get("message").unwrap_or(data);
            let role = message
                .get("role")
                .or_else(|| data.get("role"))
                .and_then(Value::as_str)?;
            if role != "user" && role != "assistant" {
                return None;
            }
            let event_kind = if role == "user" { "user" } else { "assistant" };
            (event_kind, Some(role.to_string()), content_from_data(data))
        }
    };
    Some(MappedEvent {
        event_kind: event_kind.into(),
        role,
        tool_name: None,
        content,
        result_summary: None,
    })
}

fn timestamp_from_value(value: Option<&Value>) -> i64 {
    match value {
        Some(Value::Number(number)) => number
            .as_i64()
            .or_else(|| number.as_f64().map(|number| number as i64))
            .map(crate::limits::normalize_epoch_ms)
            .unwrap_or(0),
        Some(Value::String(text)) => DateTime::parse_from_rfc3339(text)
            .map(|timestamp| timestamp.timestamp_millis())
            .unwrap_or(0),
        _ => 0,
    }
}

fn content_from_data(data: &Value) -> Option<String> {
    data.get("content")
        .or_else(|| data.get("message"))
        .and_then(text_from_value)
}

fn text_from_value(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Array(values) => {
            let values: Vec<_> = values.iter().filter_map(text_from_value).collect();
            (!values.is_empty()).then(|| values.join("\n"))
        }
        Value::Object(values) => ["text", "content", "message"]
            .iter()
            .find_map(|key| values.get(*key).and_then(text_from_value)),
        _ => None,
    }
}

fn compact_value(value: &Value) -> String {
    let text = serde_json::to_string(value).unwrap_or_default();
    let mut chars = text.chars();
    let summary: String = chars.by_ref().take(1_000).collect();
    if chars.next().is_some() {
        format!("{summary}...")
    } else {
        summary
    }
}
