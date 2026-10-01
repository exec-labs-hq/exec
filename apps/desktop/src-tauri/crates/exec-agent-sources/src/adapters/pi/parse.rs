//! Parsing for Pi JSONL sessions.

use std::fs::File;
use std::io::{BufReader, Seek, SeekFrom};
use std::path::Path;

use super::fields::{extract_text_content, parse_ts, PiRecord};
use super::identity::{make_logical_key, HARNESS_ID};
use crate::contracts::{NormalizedEvent, NormalizedTrajectory, SourceError};
use crate::coverage::SourceCoverage;
use crate::limits::MAX_JSONL_LINE_BYTES;

pub fn parse_pi_file(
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
    let mut title = format!("Pi session {session_id}");
    let mut project_hint = None;
    let mut workspace_paths = Vec::new();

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

        if row_type == Some("session") {
            if let Some(cwd) = val.get("cwd").and_then(|v| v.as_str()) {
                if !cwd.is_empty() {
                    project_hint = Some(cwd.to_string());
                    workspace_paths.push(cwd.to_string());
                }
            }
            let ts = parse_ts(val.get("timestamp"));
            if started_at == 0 && ts > 0 {
                started_at = ts;
            }
            continue;
        }

        if row_type == Some("message") {
            let ev_id = val
                .get("id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .unwrap_or_else(|| format!("ev-{sequence}"));
            let logical_key = make_logical_key(session_id, &ev_id);

            let inner_msg = val.get("message");
            let inner_ts = inner_msg.and_then(|m| m.get("timestamp"));
            let outer_ts = val.get("timestamp");
            let ts = if let Some(t) = inner_ts {
                parse_ts(Some(t))
            } else {
                parse_ts(outer_ts)
            };

            if started_at == 0 && ts > 0 {
                started_at = ts;
            }
            if ts > 0 {
                ended_at = Some(ts);
            }

            let role = inner_msg
                .and_then(|m| m.get("role"))
                .and_then(|v| v.as_str())
                .map(String::from);
            let tool_name_field = inner_msg
                .and_then(|m| m.get("toolName"))
                .and_then(|v| v.as_str())
                .map(String::from);
            let is_error_field = inner_msg
                .and_then(|m| m.get("isError"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            let (extracted_text, tool_name_content, content_error) =
                match inner_msg.and_then(|m| m.get("content")) {
                    Some(c) => extract_text_content(c),
                    None => (None, None, false),
                };

            let tool_name = tool_name_field.or(tool_name_content);
            let is_error = is_error_field || content_error;

            let (event_kind, visible_content, result_summary, outcome) = match role.as_deref() {
                Some("toolResult") => (
                    "tool_result".to_string(),
                    None,
                    extracted_text,
                    Some(if is_error {
                        "error".into()
                    } else {
                        "ok".into()
                    }),
                ),
                Some("assistant") => {
                    let kind = if tool_name.is_some() {
                        "tool_use"
                    } else {
                        "assistant"
                    };
                    (kind.to_string(), extracted_text, None, None)
                }
                Some("user") => {
                    if title.starts_with("Pi session") {
                        if let Some(c) = &extracted_text {
                            let first = c.lines().next().unwrap_or("").trim();
                            if !first.is_empty() {
                                title = first.chars().take(80).collect();
                            }
                        }
                    }
                    ("user".to_string(), extracted_text, None, None)
                }
                _ => (
                    role.clone().unwrap_or_else(|| "event".into()),
                    extracted_text,
                    None,
                    None,
                ),
            };

            sequence += 1;
            events.push(NormalizedEvent {
                logical_key,
                sequence,
                occurred_at: ts,
                event_kind,
                role,
                tool_name,
                visible_content,
                result_summary,
                outcome,
                metadata_json: None,
                truncated: false,
            });
            continue;
        }

        // Fallback for legacy flat PiRecord
        if let Ok(rec) = serde_json::from_value::<PiRecord>(val) {
            if rec.role.is_some() || rec.content.is_some() {
                let ev_id = rec.id.unwrap_or_else(|| format!("ev-{sequence}"));
                let logical_key = make_logical_key(session_id, &ev_id);
                let ts = parse_ts(rec.timestamp.as_ref());
                if started_at == 0 && ts > 0 {
                    started_at = ts;
                }
                if ts > 0 {
                    ended_at = Some(ts);
                }

                let (visible_content, _, _) = match rec.content {
                    Some(ref c) => extract_text_content(c),
                    None => (None, None, false),
                };

                if rec.role.as_deref() == Some("user") && title.starts_with("Pi session") {
                    if let Some(c) = &visible_content {
                        let first = c.lines().next().unwrap_or("").trim();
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
                    event_kind: rec.role.clone().unwrap_or_else(|| "event".into()),
                    role: rec.role,
                    tool_name: None,
                    visible_content,
                    result_summary: rec.tool_result,
                    outcome: None,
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
        outcome: "unknown".into(),
        coverage: SourceCoverage::Complete,
        title,
        events,
    };

    Ok((trajectory, current_offset))
}
