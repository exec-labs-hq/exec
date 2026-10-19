//! Parsing for Kimi Code `wire.jsonl` journals.
//!
//! The journal records everything that happens in a session. The conversation is the
//! user's prompts (`turn.prompt`) and, inside `context.append_loop_event` rows, each loop
//! step's text, tool calls and tool results. The same prompt is also appended to the
//! context as a message, which is why prompts are read from `turn.prompt` alone.

use std::path::Path;

use serde_json::Value;

use super::discover::session_dir;
use super::identity::{DISPLAY_NAME, HARNESS_ID};
use crate::contracts::{NormalizedTrajectory, SourceError};
use crate::jsonl::for_each_json_line;
use crate::session::SessionBuilder;
use crate::values::{read_json_file, timestamp_ms, tool_input_summary};

pub fn parse_kimi_file(
    path: &Path,
    session_id: &str,
    start_offset: u64,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    let mut session = SessionBuilder::new(HARNESS_ID, DISPLAY_NAME, session_id);
    let cwd = session_dir(path)
        .and_then(|dir| read_json_file(&dir.join("state.json")))
        .and_then(|state| state.get("cwd").and_then(Value::as_str).map(str::to_string));
    if let Some(cwd) = cwd {
        session.workspace(&cwd);
    }
    let resume = for_each_json_line(path, start_offset, |offset, record| {
        read_record(&mut session, offset, record);
    })?;
    Ok((session.finish(), resume))
}

fn read_record(session: &mut SessionBuilder, offset: u64, record: &Value) {
    let at = timestamp_ms(record.get("time"));
    match record.get("type").and_then(Value::as_str) {
        Some("turn.prompt")
            if record.pointer("/origin/kind").and_then(Value::as_str) == Some("user") =>
        {
            let key = record
                .get("promptId")
                .and_then(Value::as_str)
                .map_or_else(|| format!("o{offset}"), str::to_string);
            session.user(&key, at, &prompt_text(record));
        }
        Some("context.append_loop_event") => {
            if let Some(event) = record.get("event") {
                read_loop_event(session, offset, at, event);
            }
        }
        _ => {}
    }
}

fn prompt_text(record: &Value) -> String {
    record
        .get("input")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|part| part.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n")
}

fn read_loop_event(session: &mut SessionBuilder, offset: u64, at: i64, event: &Value) {
    let id = |field: &str| {
        event
            .get(field)
            .and_then(Value::as_str)
            .map_or_else(|| format!("o{offset}"), str::to_string)
    };
    match event.get("type").and_then(Value::as_str) {
        Some("content.part")
            if event.pointer("/part/type").and_then(Value::as_str) == Some("text") =>
        {
            if let Some(text) = event.pointer("/part/text").and_then(Value::as_str) {
                session.assistant(&id("uuid"), at, text);
            }
        }
        Some("tool.call") => {
            let Some(name) = event.get("name").and_then(Value::as_str) else {
                return;
            };
            let summary = event.get("args").and_then(tool_input_summary);
            session.tool_use(&id("uuid"), at, name, summary.as_deref());
        }
        Some("tool.result") => {
            let result = event.get("result");
            let error = result.and_then(|r| r.get("error")).and_then(Value::as_str);
            let output = result.and_then(|r| r.get("output")).and_then(Value::as_str);
            let text = error.or(output).filter(|text| !text.trim().is_empty());
            session.tool_result(
                &format!("result:{}", id("toolCallId")),
                at,
                text,
                error.is_some(),
            );
        }
        _ => {}
    }
}
