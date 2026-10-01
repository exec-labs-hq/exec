//! Parsing for Codex rollout JSONL files.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Seek, SeekFrom};
use std::path::Path;

use super::fields::{extract_text_blocks, parse_ts, CodexRecord};
use super::identity::{make_logical_key, HARNESS_ID};
use crate::contracts::{NormalizedEvent, NormalizedTrajectory, SourceError};
use crate::coverage::SourceCoverage;
use crate::limits::MAX_JSONL_LINE_BYTES;

pub fn parse_codex_file(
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
    let mut title = format!("Codex session {session_id}");
    let mut project_hint = None;
    let mut workspace_paths = Vec::new();
    let mut session_outcome = "unknown".to_string();
    let mut tool_names: HashMap<String, String> = HashMap::new();

    loop {
        let bytes_read = match crate::limits::read_bounded_line(
            &mut reader,
            &mut line_buf,
            MAX_JSONL_LINE_BYTES,
        ) {
            Ok(n) => n,
            Err(SourceError::LineTooLarge(_, _)) => {
                continue;
            }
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

        let val: serde_json::Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(_) => continue,
        };

        let row_type = val.get("type").and_then(|v| v.as_str());

        if row_type == Some("session_meta") {
            if let Some(payload) = val.get("payload") {
                if let Some(cwd) = payload.get("cwd").and_then(|v| v.as_str()) {
                    if !cwd.is_empty() {
                        project_hint = Some(cwd.to_string());
                        workspace_paths.push(cwd.to_string());
                    }
                }
            }
            let ts = parse_ts(val.get("timestamp"));
            if started_at == 0 && ts > 0 {
                started_at = ts;
            }
            continue;
        }

        if row_type == Some("event_msg") {
            if let Some(payload) = val.get("payload") {
                let event_type = payload.get("type").and_then(|v| v.as_str());
                if event_type == Some("task_complete") {
                    session_outcome = "completed".to_string();
                } else if event_type == Some("turn_aborted") {
                    session_outcome = "aborted".to_string();
                }
            }
            continue;
        }

        if row_type == Some("response_item") {
            if let Some(payload) = val.get("payload") {
                let ptype = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let ts = parse_ts(val.get("timestamp"));
                if started_at == 0 && ts > 0 {
                    started_at = ts;
                }
                if ts > 0 {
                    ended_at = Some(ts);
                }

                let ev_id = payload
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .unwrap_or_else(|| format!("ev-{sequence}"));
                let logical_key = make_logical_key(session_id, &ev_id);

                match ptype {
                    "message" => {
                        let role = payload
                            .get("role")
                            .and_then(|v| v.as_str())
                            .map(String::from);
                        let content = extract_text_blocks(payload.get("content"));
                        let is_user = role.as_deref() == Some("user");
                        if is_user && title.starts_with("Codex session") {
                            if let Some(t) = &content {
                                let first = t.lines().next().unwrap_or("").trim();
                                if !first.is_empty() {
                                    title = first.chars().take(80).collect();
                                }
                            }
                        }
                        sequence += 1;
                        events.push(NormalizedEvent {
                            logical_key,
                            sequence,
                            occurred_at: ts,
                            event_kind: if is_user {
                                "user".into()
                            } else {
                                "assistant".into()
                            },
                            role,
                            tool_name: None,
                            visible_content: content,
                            result_summary: None,
                            outcome: None,
                            metadata_json: None,
                            truncated: false,
                        });
                    }
                    "agent_message" => {
                        let content = extract_text_blocks(payload.get("content"));
                        sequence += 1;
                        events.push(NormalizedEvent {
                            logical_key,
                            sequence,
                            occurred_at: ts,
                            event_kind: "assistant".into(),
                            role: Some("assistant".into()),
                            tool_name: None,
                            visible_content: content,
                            result_summary: None,
                            outcome: None,
                            metadata_json: None,
                            truncated: false,
                        });
                    }
                    "function_call" | "custom_tool_call" => {
                        let tool_name = payload
                            .get("name")
                            .and_then(|v| v.as_str())
                            .map(String::from);
                        let args_str = payload
                            .get("arguments")
                            .and_then(|v| {
                                if v.is_string() {
                                    v.as_str().map(String::from)
                                } else {
                                    Some(v.to_string())
                                }
                            })
                            .or_else(|| {
                                payload.get("input").map(|v| {
                                    if v.is_string() {
                                        v.as_str().unwrap_or("").to_string()
                                    } else {
                                        v.to_string()
                                    }
                                })
                            });
                        if let (Some(call_id), Some(name)) = (
                            payload.get("id").and_then(|v| v.as_str()),
                            tool_name.as_deref(),
                        ) {
                            tool_names.insert(call_id.to_string(), name.to_string());
                        }
                        sequence += 1;
                        events.push(NormalizedEvent {
                            logical_key,
                            sequence,
                            occurred_at: ts,
                            event_kind: "tool_use".into(),
                            role: Some("assistant".into()),
                            tool_name,
                            visible_content: args_str,
                            result_summary: None,
                            outcome: None,
                            metadata_json: None,
                            truncated: false,
                        });
                    }
                    "function_call_output" | "custom_tool_call_output" => {
                        let tool_name = payload
                            .get("call_id")
                            .or_else(|| payload.get("tool_call_id"))
                            .and_then(|v| v.as_str())
                            .and_then(|call_id| tool_names.get(call_id))
                            .cloned();
                        let output = payload.get("output").map(|v| {
                            if v.is_string() {
                                v.as_str().unwrap_or("").to_string()
                            } else {
                                v.to_string()
                            }
                        });
                        sequence += 1;
                        events.push(NormalizedEvent {
                            logical_key,
                            sequence,
                            occurred_at: ts,
                            event_kind: "tool_result".into(),
                            role: Some("tool".into()),
                            tool_name,
                            visible_content: None,
                            result_summary: output,
                            outcome: Some("ok".into()),
                            metadata_json: None,
                            truncated: false,
                        });
                    }
                    _ => {}
                }
            }
            continue;
        }

        // Fallback for legacy flat CodexRecord
        if let Ok(record) = serde_json::from_value::<CodexRecord>(val) {
            if record.role.is_some() || record.text.is_some() {
                let ev_id = record.id.unwrap_or_else(|| format!("ev-{sequence}"));
                let logical_key = make_logical_key(session_id, &ev_id);
                let ts = parse_ts(record.timestamp.as_ref());
                if started_at == 0 && ts > 0 {
                    started_at = ts;
                }
                if ts > 0 {
                    ended_at = Some(ts);
                }

                let kind = record.r#type.unwrap_or_else(|| "message".into());
                let role = record.role.clone();
                if role.as_deref() == Some("user") && title.starts_with("Codex session") {
                    if let Some(t) = &record.text {
                        let first = t.lines().next().unwrap_or("").trim();
                        if !first.is_empty() {
                            title = first.chars().take(80).collect();
                        }
                    }
                }

                sequence += 1;
                events.push(NormalizedEvent {
                    logical_key,
                    sequence,
                    occurred_at: ts,
                    event_kind: kind,
                    role,
                    tool_name: record.tool_name,
                    visible_content: record.text,
                    result_summary: record.tool_result,
                    outcome: record.outcome,
                    metadata_json: None,
                    truncated: false,
                });
            }
        }
    }

    let trajectory = NormalizedTrajectory {
        harness_id: HARNESS_ID.into(),
        native_session_id: session_id.into(),
        project_hint,
        workspace_paths,
        started_at,
        ended_at,
        outcome: session_outcome,
        coverage: SourceCoverage::Complete,
        title,
        events,
    };

    Ok((trajectory, current_offset))
}
