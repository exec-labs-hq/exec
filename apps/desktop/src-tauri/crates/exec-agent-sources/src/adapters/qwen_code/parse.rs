//! Parsing for Qwen Code chat JSONL.
//!
//! One record per turn, each naming the folder it ran in as `cwd`. Message text lives in
//! Gemini-style `message.parts`: plain `text`, `functionCall` and `functionResponse`.
//! `system` records are telemetry, and a user record counts as the person speaking only
//! when its `provenance` says `real_user`.

use std::path::Path;

use serde_json::Value;

use super::identity::{DISPLAY_NAME, HARNESS_ID};
use crate::blocks::{emit, Block};
use crate::contracts::{NormalizedTrajectory, SourceError};
use crate::jsonl::for_each_json_line;
use crate::session::SessionBuilder;
use crate::values::{timestamp_ms, tool_input_summary};

pub fn parse_qwen_file(
    path: &Path,
    session_id: &str,
    start_offset: u64,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    let mut session = SessionBuilder::new(HARNESS_ID, DISPLAY_NAME, session_id);
    let resume = for_each_json_line(path, start_offset, |offset, record| {
        read_record(&mut session, offset, record);
    })?;
    Ok((session.finish(), resume))
}

fn read_record(session: &mut SessionBuilder, offset: u64, record: &Value) {
    if !session.has_workspace() {
        if let Some(cwd) = record.get("cwd").and_then(Value::as_str) {
            session.workspace(cwd);
        }
    }
    let role = match record.get("type").and_then(Value::as_str) {
        Some("user") if record.get("provenance").and_then(Value::as_str) == Some("real_user") => {
            "user"
        }
        Some("assistant") => "assistant",
        Some("tool_result") => "tool",
        _ => return,
    };
    let Some(parts) = record.pointer("/message/parts").and_then(Value::as_array) else {
        return;
    };
    let failed = record.pointer("/toolCallResult/error").is_some();
    let id = record
        .get("uuid")
        .and_then(Value::as_str)
        .map_or_else(|| format!("o{offset}"), str::to_string);
    let blocks = parts
        .iter()
        .filter_map(|part| block(part, failed))
        .collect();
    emit(
        session,
        &id,
        timestamp_ms(record.get("timestamp")),
        role,
        blocks,
    );
}

fn block(part: &Value, failed: bool) -> Option<Block> {
    if let Some(call) = part.get("functionCall") {
        return Some(Block::ToolUse {
            name: call.get("name")?.as_str()?.to_string(),
            summary: call.get("args").and_then(tool_input_summary),
        });
    }
    if let Some(response) = part.get("functionResponse").and_then(|r| r.get("response")) {
        let error = response.get("error").and_then(text_of);
        let is_error = failed || error.is_some();
        return Some(Block::ToolResult {
            text: error.or_else(|| response.get("output").and_then(text_of)),
            is_error,
        });
    }
    if part.get("thought").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    Some(Block::Text(part.get("text")?.as_str()?.to_string()))
}

fn text_of(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::String(text) => Some(text.clone()).filter(|text| !text.trim().is_empty()),
        other => Some(other.to_string()),
    }
}
