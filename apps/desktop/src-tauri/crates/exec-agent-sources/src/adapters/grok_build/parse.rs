//! Parsing for Grok Build `chat_history.jsonl`.
//!
//! The history holds the conversation next to everything Grok injects: its system prompt,
//! workspace info, skill lists and encrypted reasoning. A person's prompt is a `user` row
//! with a `prompt_index`; a reply is an `assistant` row. A tool call is a field of the
//! `assistant` row, and its result is a `tool_result` row of its own. Rows carry no time,
//! so events take the session's creation time from `summary.json`, which also names the
//! folder and title.

use std::path::Path;

use serde_json::Value;

use super::identity::{DISPLAY_NAME, HARNESS_ID};
use crate::blocks::{blocks, Block};
use crate::contracts::{NormalizedTrajectory, SourceError};
use crate::jsonl::for_each_json_line;
use crate::session::SessionBuilder;
use crate::values::{
    percent_decode, read_json_file, timestamp_ms, tool_input_summary, unwrap_user_query,
};

pub fn parse_grok_file(
    path: &Path,
    session_id: &str,
    start_offset: u64,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    let session_dir = path.parent();
    let summary = session_dir.and_then(|dir| read_json_file(&dir.join("summary.json")));
    let created_at = summary
        .as_ref()
        .map_or(0, |s| timestamp_ms(s.get("created_at")));
    let mut session =
        SessionBuilder::new(HARNESS_ID, DISPLAY_NAME, session_id).default_time(created_at);

    let summary_text = |pointer: &str| {
        summary
            .as_ref()
            .and_then(|s| s.pointer(pointer))
            .and_then(Value::as_str)
    };
    let folder = summary_text("/info/cwd")
        .map(str::to_string)
        .or_else(|| folder_from_directory_name(session_dir));
    if let Some(folder) = folder {
        session.workspace(&folder);
    }
    if let Some(title) = summary_text("/generated_title").filter(|t| !t.trim().is_empty()) {
        session.title(title);
    }

    let resume = for_each_json_line(path, start_offset, |offset, record| {
        read_record(&mut session, offset, record);
    })?;
    Ok((session.finish(), resume))
}

fn read_record(session: &mut SessionBuilder, offset: u64, record: &Value) {
    match record.get("type").and_then(Value::as_str) {
        Some("user") => read_prompt(session, record),
        Some("assistant") => read_reply(session, offset, record),
        Some("tool_result") => read_tool_result(session, offset, record),
        _ => {}
    }
}

fn read_prompt(session: &mut SessionBuilder, record: &Value) {
    let (Some(content), Some(index)) = (
        record.get("content"),
        record.get("prompt_index").and_then(Value::as_u64),
    ) else {
        return;
    };
    if let Some(request) = unwrap_user_query(&text_of(content)) {
        session.user(&format!("p{index}"), 0, &request);
    }
}

/// The reply text, then each tool call it made. A call is keyed by Grok's own call id, so
/// its key is the same on every read of the file.
fn read_reply(session: &mut SessionBuilder, offset: u64, record: &Value) {
    if let Some(content) = record.get("content") {
        session.assistant(&format!("o{offset}"), 0, &text_of(content));
    }
    let calls = record.get("tool_calls").and_then(Value::as_array);
    for (index, call) in calls.into_iter().flatten().enumerate() {
        let Some(name) = call.get("name").and_then(Value::as_str) else {
            continue;
        };
        // `arguments` is a JSON document inside a string. When it is not valid JSON the
        // call is still recorded by name, without a summary of what it touched.
        let summary = call
            .get("arguments")
            .and_then(Value::as_str)
            .and_then(|arguments| serde_json::from_str::<Value>(arguments).ok())
            .and_then(|arguments| tool_input_summary(&arguments));
        let key = match call.get("id").and_then(Value::as_str) {
            Some(id) => format!("t{id}"),
            None => format!("t{offset}.{index}"),
        };
        session.tool_use(&key, 0, name, summary.as_deref());
    }
}

fn read_tool_result(session: &mut SessionBuilder, offset: u64, record: &Value) {
    let text = record.get("content").map(text_of).unwrap_or_default();
    let key = match record.get("tool_call_id").and_then(Value::as_str) {
        Some(id) => format!("r{id}"),
        None => format!("r{offset}"),
    };
    session.tool_result(
        &key,
        0,
        (!text.trim().is_empty()).then_some(text.as_str()),
        false,
    );
}

fn text_of(content: &Value) -> String {
    blocks(content)
        .into_iter()
        .filter_map(|block| match block {
            Block::Text(text) => Some(text),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The folder in `<url-encoded folder>/<session>`, for sessions with no readable summary.
fn folder_from_directory_name(session_dir: Option<&Path>) -> Option<String> {
    let encoded = session_dir?.parent()?.file_name()?.to_str()?;
    let folder = percent_decode(encoded);
    folder.starts_with('/').then_some(folder)
}
