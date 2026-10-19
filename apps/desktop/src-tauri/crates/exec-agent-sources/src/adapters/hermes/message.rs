//! One Hermes `messages` row as conversation events.
//!
//! Hermes stores a tool call as a JSON column of the assistant row, in the OpenAI shape, and
//! a tool's output as a `tool` row whose content is a JSON document. Both are recorded as
//! tool events. Stored as ordinary text under the `tool` role they would carry file contents
//! and command output past a content level that keeps only what was said, and the repeated
//! tool failure signal would never see the tool's name.

use serde_json::Value;

use super::identity::make_logical_key;
use crate::contracts::NormalizedEvent;
use crate::values::tool_input_summary;

pub(super) struct Row<'a> {
    pub role: &'a str,
    pub content: Option<&'a str>,
    pub tool_calls: Option<&'a str>,
    pub tool_name: Option<&'a str>,
}

struct Call {
    name: String,
    summary: Option<String>,
}

/// The events of one row. An ordinary row keeps the key it always had, `<session>:<id>`; a
/// tool call is keyed `<session>:<id>#t<n>` so one row's events never share a key.
pub(super) fn events(
    session_id: &str,
    message_id: &str,
    at: i64,
    sequence: &mut u32,
    row: &Row,
) -> Vec<NormalizedEvent> {
    let key = |suffix: &str| make_logical_key(session_id, &format!("{message_id}{suffix}"));
    let mut next = || {
        *sequence += 1;
        *sequence
    };
    let calls = tool_calls(row.tool_calls);
    match row.role {
        "tool" => {
            let text = row
                .content
                .map(result_text)
                .filter(|t| !t.trim().is_empty());
            // A silent success adds nothing, as in every other adapter.
            let Some(text) = text else {
                return Vec::new();
            };
            vec![NormalizedEvent {
                tool_name: row.tool_name.map(str::to_string),
                result_summary: Some(text),
                outcome: Some("ok".into()),
                ..event(key(""), next(), at, "tool_result", "tool")
            }]
        }
        "assistant" if !calls.is_empty() => {
            let mut events = Vec::new();
            if let Some(text) = row.content.filter(|t| !t.trim().is_empty()) {
                events.push(NormalizedEvent {
                    visible_content: Some(text.to_string()),
                    ..event(key(""), next(), at, "message", "assistant")
                });
            }
            for (index, call) in calls.into_iter().enumerate() {
                events.push(NormalizedEvent {
                    tool_name: Some(call.name),
                    visible_content: call.summary,
                    ..event(
                        key(&format!("#t{index}")),
                        next(),
                        at,
                        "tool_use",
                        "assistant",
                    )
                });
            }
            events
        }
        role @ ("user" | "assistant") => vec![NormalizedEvent {
            visible_content: row.content.map(str::to_string),
            ..event(key(""), next(), at, "message", role)
        }],
        _ => Vec::new(),
    }
}

fn event(key: String, sequence: u32, at: i64, kind: &str, role: &str) -> NormalizedEvent {
    NormalizedEvent {
        logical_key: key,
        sequence,
        occurred_at: at,
        event_kind: kind.into(),
        role: Some(role.into()),
        tool_name: None,
        visible_content: None,
        result_summary: None,
        outcome: None,
        metadata_json: None,
        truncated: false,
    }
}

/// The calls in an assistant row's `tool_calls` column. Each `arguments` is a JSON document
/// inside a string; when it is not valid JSON the call is kept by name without a summary.
fn tool_calls(column: Option<&str>) -> Vec<Call> {
    let Some(Value::Array(items)) = column.and_then(|json| serde_json::from_str(json).ok()) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let function = item.get("function")?;
            let name = function.get("name")?.as_str()?.to_string();
            let summary = function
                .get("arguments")
                .and_then(Value::as_str)
                .and_then(|arguments| serde_json::from_str::<Value>(arguments).ok())
                .and_then(|arguments| tool_input_summary(&arguments));
            Some(Call { name, summary })
        })
        .collect()
}

/// A tool row's content is usually `{"content": "<text>", ...metadata}`. The text is what the
/// tool returned; any other shape is kept as written.
fn result_text(content: &str) -> String {
    let Ok(Value::Object(fields)) = serde_json::from_str::<Value>(content) else {
        return content.to_string();
    };
    ["content", "output"]
        .iter()
        .find_map(|key| fields.get(*key).and_then(Value::as_str))
        .map_or_else(|| content.to_string(), str::to_string)
}
