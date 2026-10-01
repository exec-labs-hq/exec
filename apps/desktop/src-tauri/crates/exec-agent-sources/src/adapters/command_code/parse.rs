//! Parsing for Command Code session JSONL.

use chrono::DateTime;
use serde::Deserialize;
use serde_json::Value;
use std::fs::File;
use std::io::{BufReader, Seek, SeekFrom};
use std::path::Path;

use super::identity::{make_logical_key, HARNESS_ID};
use crate::contracts::{NormalizedEvent, NormalizedTrajectory, SourceError};
use crate::coverage::SourceCoverage;
use crate::limits::MAX_JSONL_LINE_BYTES;

#[derive(Debug, Deserialize)]
pub struct CommandCodeRecord {
    pub id: Option<String>,
    pub timestamp: Option<Value>,
    pub role: Option<String>,
    pub content: Option<Value>,
    pub message: Option<CommandCodeMessage>,
}

#[derive(Debug, Deserialize)]
pub struct CommandCodeMessage {
    pub role: Option<String>,
    pub content: Option<Value>,
}

pub fn parse_command_code_file(
    path: &Path,
    session_id: &str,
    start_offset: u64,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    let mut file = File::open(path)?;
    crate::limits::check_file_size(&file, crate::limits::MAX_SOURCE_FILE_BYTES, path)?;
    file.seek(SeekFrom::Start(start_offset))?;
    let mut reader = BufReader::new(file);

    let mut events = Vec::new();
    let mut current_offset = start_offset;
    let mut line_buf = String::new();
    let mut sequence: u32 = 0;
    let mut started_at: i64 = 0;
    let mut ended_at: Option<i64> = None;
    let mut title = format!("Command Code session {session_id}");

    loop {
        let bytes_read = match crate::limits::read_bounded_line(
            &mut reader,
            &mut line_buf,
            MAX_JSONL_LINE_BYTES,
        ) {
            Ok(n) => n,
            Err(SourceError::LineTooLarge(_, _)) => continue,
            Err(e) => return Err(e),
        };
        if bytes_read == 0 || !line_buf.ends_with('\n') {
            break;
        }
        current_offset += bytes_read as u64;

        let trimmed = line_buf.trim();
        if trimmed.is_empty() {
            continue;
        }

        let Ok(rec) = serde_json::from_str::<CommandCodeRecord>(trimmed) else {
            continue;
        };
        let role = rec
            .message
            .as_ref()
            .and_then(|message| message.role.clone())
            .or(rec.role);
        let Some(role) = role else {
            continue;
        };
        let content = rec
            .message
            .as_ref()
            .and_then(|message| message.content.as_ref())
            .or(rec.content.as_ref())
            .and_then(text_from_value);
        let ts = timestamp_from_value(rec.timestamp.as_ref());
        if started_at == 0 && ts > 0 {
            started_at = ts;
        }
        if ts > 0 {
            ended_at = Some(ts);
        }

        if role == "user" && title.starts_with("Command Code session") {
            if let Some(value) = &content {
                let first = value.lines().next().unwrap_or("").trim();
                if !first.is_empty() {
                    title = first.chars().take(80).collect();
                }
            }
        }

        sequence += 1;
        let ev_id = rec.id.unwrap_or_else(|| format!("ev-{sequence}"));
        events.push(NormalizedEvent {
            logical_key: make_logical_key(session_id, &ev_id),
            sequence,
            occurred_at: ts,
            event_kind: role.clone(),
            role: Some(role),
            tool_name: None,
            visible_content: content,
            result_summary: None,
            outcome: None,
            metadata_json: None,
            truncated: false,
        });
    }

    Ok((
        NormalizedTrajectory {
            harness_id: HARNESS_ID.into(),
            native_session_id: session_id.into(),
            project_hint: None,
            workspace_paths: Vec::new(),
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
