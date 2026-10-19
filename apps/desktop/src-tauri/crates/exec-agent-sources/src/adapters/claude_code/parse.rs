//! Parsing for Claude Code session JSONL.
//!
//! A session file mixes conversation rows (`user`, `assistant`) with bookkeeping rows
//! (`attachment`, `system`, `mode`, `file-history-*`, `cost-state`, ...). Only the
//! conversation is kept. Message text lives under `message.content`, as a string or typed
//! blocks, and every row names the folder the session ran in as `cwd`.

use std::path::Path;

use serde_json::Value;

use super::identity::{DISPLAY_NAME, HARNESS_ID};
use crate::blocks::add_message;
use crate::contracts::{NormalizedTrajectory, SourceError};
use crate::jsonl::for_each_json_line;
use crate::session::SessionBuilder;
use crate::values::timestamp_ms;

pub fn parse_claude_file(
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
    match record.get("type").and_then(Value::as_str) {
        Some("ai-title") => {
            if let Some(title) = record.get("aiTitle").and_then(Value::as_str) {
                session.title(title);
            }
        }
        Some(role @ ("user" | "assistant")) if is_conversation(record) => {
            read_message(session, offset, record, role);
        }
        _ => {}
    }
}

/// Rows the agent wrote about itself: injected caveats and sub-agent traffic.
fn is_conversation(record: &Value) -> bool {
    let flag = |name: &str| record.get(name).and_then(Value::as_bool).unwrap_or(false);
    !flag("isMeta") && !flag("isSidechain")
}

fn read_message(session: &mut SessionBuilder, offset: u64, record: &Value, role: &str) {
    let Some(content) = record.pointer("/message/content") else {
        return;
    };
    let id = record
        .get("uuid")
        .and_then(Value::as_str)
        .map_or_else(|| format!("o{offset}"), str::to_string);
    let at = timestamp_ms(record.get("timestamp"));

    add_message(session, &id, at, role, content);
}
