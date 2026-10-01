//! Parsing for Antigravity transcript lines.

use chrono::DateTime;
use serde::Deserialize;
use std::fs::File;
use std::io::{BufReader, Seek, SeekFrom};
use std::path::Path;

use super::identity::{make_logical_key, HARNESS_ID};
use crate::contracts::{NormalizedEvent, NormalizedTrajectory, SourceError};
use crate::coverage::SourceCoverage;
use crate::limits::MAX_JSONL_LINE_BYTES;

#[derive(Debug, Deserialize)]
pub struct AntigravityLine {
    pub step_index: Option<u64>,
    pub source: Option<String>,
    #[serde(rename = "type")]
    pub event_type: Option<String>,
    pub status: Option<String>,
    pub created_at: Option<String>,
    pub content: Option<String>,
    pub tool_calls: Option<serde_json::Value>,
    pub error: Option<String>,
}

pub fn parse_transcript_file(
    path: &Path,
    conversation_id: &str,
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
    let mut title = format!("Antigravity session {conversation_id}");
    let mut project_hint: Option<String> = None;
    let mut workspace_paths: Vec<String> = Vec::new();
    let mut pending_tool_name: Option<String> = None;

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
        if bytes_read == 0 {
            break;
        }

        // Detect incomplete line at EOF (no trailing newline)
        if !line_buf.ends_with('\n') {
            break;
        }
        current_offset += bytes_read as u64;

        let trimmed = line_buf.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Ok(raw) = serde_json::from_str::<AntigravityLine>(trimmed) {
            let step_index = raw.step_index.unwrap_or(sequence as u64);
            let source = raw.source.unwrap_or_else(|| "UNKNOWN".into());
            let ev_type = raw.event_type.unwrap_or_else(|| "UNKNOWN".into());
            let logical_key = make_logical_key(conversation_id, step_index, &source, &ev_type);

            let timestamp = raw
                .created_at
                .as_deref()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.timestamp_millis())
                .unwrap_or(0);

            if started_at == 0 && timestamp > 0 {
                started_at = timestamp;
            }
            if timestamp > 0 {
                ended_at = Some(timestamp);
            }

            // Extract initial prompt as candidate title
            if ev_type == "USER_INPUT" && title.starts_with("Antigravity session") {
                if let Some(c) = &raw.content {
                    let first_line = c.lines().next().unwrap_or("").trim();
                    if !first_line.is_empty() {
                        title = first_line.chars().take(80).collect();
                    }
                }
            }

            extract_paths_from_tool_calls(&raw.tool_calls, &mut workspace_paths);
            if project_hint.is_none() {
                if let Some(first) = workspace_paths.first() {
                    project_hint = Some(first.clone());
                }
            }

            let tool_name = extract_tool_name(&raw.tool_calls);
            let tool_description = describe_tool_calls(&raw.tool_calls);
            let (event_kind, role, tool_name, visible_content, result_summary) =
                match ev_type.as_str() {
                    "USER_INPUT" => {
                        pending_tool_name = None;
                        ("user".into(), Some("user".into()), None, raw.content, None)
                    }
                    "PLANNER_RESPONSE" | "TOOL_CALL" if tool_name.is_some() => {
                        pending_tool_name = tool_name.clone();
                        (
                            "tool_use".into(),
                            Some("assistant".into()),
                            tool_name,
                            tool_description,
                            None,
                        )
                    }
                    "GENERIC" if pending_tool_name.is_some() => (
                        "tool_result".into(),
                        Some("tool".into()),
                        pending_tool_name.take(),
                        None,
                        raw.content,
                    ),
                    "PLANNER_RESPONSE" => {
                        pending_tool_name = None;
                        (
                            "assistant".into(),
                            Some("assistant".into()),
                            None,
                            raw.content,
                            None,
                        )
                    }
                    _ => {
                        pending_tool_name = None;
                        (ev_type, None, None, raw.content, None)
                    }
                };

            sequence += 1;
            events.push(NormalizedEvent {
                logical_key,
                sequence,
                occurred_at: timestamp,
                event_kind,
                role,
                tool_name,
                visible_content,
                result_summary,
                outcome: raw.status,
                metadata_json: None,
                truncated: false,
            });
        }
    }

    let trajectory = NormalizedTrajectory {
        harness_id: HARNESS_ID.into(),
        native_session_id: conversation_id.into(),
        project_hint,
        workspace_paths,
        started_at,
        ended_at,
        outcome: "unknown".into(),
        coverage: SourceCoverage::Partial, // PRD specifies Antigravity older sessions can miss terminal failures
        title,
        events,
    };

    Ok((trajectory, current_offset))
}

fn extract_tool_name(tool_calls: &Option<serde_json::Value>) -> Option<String> {
    let calls = tool_calls.as_ref()?.as_array()?;
    let names: Vec<_> = calls
        .iter()
        .filter_map(|call| call.get("name")?.as_str())
        .collect();
    (!names.is_empty()).then(|| names.join(" + "))
}

fn describe_tool_calls(tool_calls: &Option<serde_json::Value>) -> Option<String> {
    let calls = tool_calls.as_ref()?.as_array()?;
    let descriptions: Vec<_> = calls
        .iter()
        .filter_map(|call| {
            let name = call.get("name")?.as_str()?;
            let args = call
                .get("args")
                .or_else(|| call.get("parameters"))
                .and_then(|value| serde_json::to_string(value).ok());
            Some(match args {
                Some(args) => format!("[tool: {name}] {args}"),
                None => format!("[tool: {name}]"),
            })
        })
        .collect();
    (!descriptions.is_empty()).then(|| descriptions.join("\n"))
}

fn extract_paths_from_tool_calls(tool_calls: &Option<serde_json::Value>, paths: &mut Vec<String>) {
    let Some(calls) = tool_calls.as_ref().and_then(|v| v.as_array()) else {
        return;
    };
    for call in calls {
        let args = call.get("args").or_else(|| call.get("parameters"));
        if let Some(args_val) = args {
            for key in &[
                "Cwd",
                "cwd",
                "Workspace",
                "workspace",
                "workspace_path",
                "workspacePath",
            ] {
                if let Some(val) = args_val.get(key).and_then(|v| v.as_str()) {
                    let trimmed = val.trim();
                    if !trimmed.is_empty() && !paths.contains(&trimmed.to_string()) {
                        paths.push(trimmed.to_string());
                    }
                }
            }
            for key in &["AbsolutePath", "TargetFile", "target_file", "path"] {
                if let Some(val) = args_val.get(key).and_then(|v| v.as_str()) {
                    let trimmed = val.trim();
                    if let Some(parent) = std::path::Path::new(trimmed).parent() {
                        let p_str = parent.to_string_lossy().into_owned();
                        if !p_str.is_empty() && !paths.contains(&p_str) {
                            paths.push(p_str);
                        }
                    }
                }
            }
        }
    }
}
