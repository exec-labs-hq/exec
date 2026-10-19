//! Parsing for Codex rollout JSONL files.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

use super::fields::{extract_text_blocks, parse_ts, CodexRecord};
use super::identity::{make_logical_key, HARNESS_ID};
use crate::contracts::{NormalizedEvent, NormalizedTrajectory, SourceError};
use crate::coverage::SourceCoverage;
use crate::jsonl::{for_each_json_line, read_json_lines};

pub fn parse_codex_file(
    path: &Path,
    session_id: &str,
    start_offset: u64,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    if path.extension().and_then(|e| e.to_str()) == Some("zst") {
        return parse_compressed_codex_file(path, session_id);
    }
    let mut parser = CodexStreamParser::new(session_id);
    let offset = for_each_json_line(path, start_offset, |line_offset, val| {
        parser.absorb(line_offset, val);
    })?;
    Ok((parser.finish(session_id), offset))
}

/// A rollout Codex compressed to `.jsonl.zst`. An archive never changes, so it is read whole
/// and the returned offset is its compressed size, which marks it fully scanned. What it
/// expands to is held to the same size limit as a plain file. An archive that cannot be
/// decoded is reported as a corrupt record so the scan can skip it and go on.
fn parse_compressed_codex_file(
    path: &Path,
    session_id: &str,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    let file = File::open(path)?;
    let compressed_size =
        crate::limits::check_file_size(&file, crate::limits::MAX_SOURCE_FILE_BYTES, path)?;
    let corrupt =
        |reason: String| SourceError::CorruptRecord(0, format!("{}: {reason}", path.display()));
    let decoder =
        ruzstd::decoding::StreamingDecoder::new(file).map_err(|e| corrupt(e.to_string()))?;
    let limit = crate::limits::MAX_SOURCE_FILE_BYTES;
    // One byte past the limit is read, so hitting that byte proves the archive expands further.
    let mut capped = decoder.take(limit + 1);
    let (trajectory, _) =
        parse_codex_stream(BufReader::new(&mut capped), session_id, 0).map_err(|e| match e {
            SourceError::Io(io) => corrupt(io.to_string()),
            other => other,
        })?;
    if capped.limit() == 0 {
        return Err(SourceError::FileTooLarge(limit, path.display().to_string()));
    }
    Ok((trajectory, compressed_size))
}

/// Parses Codex rollout rows from `reader`, which is positioned `start_offset` bytes in.
/// Returns the trajectory and the offset after the last complete row.
fn parse_codex_stream<R: BufRead>(
    reader: R,
    session_id: &str,
    start_offset: u64,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    let mut parser = CodexStreamParser::new(session_id);
    let offset = read_json_lines(reader, start_offset, |line_offset, val| {
        parser.absorb(line_offset, val);
    })?;
    Ok((parser.finish(session_id), offset))
}

struct CodexStreamParser<'a> {
    session_id: &'a str,
    events: Vec<NormalizedEvent>,
    sequence: u32,
    started_at: i64,
    ended_at: Option<i64>,
    title: String,
    project_hint: Option<String>,
    workspace_paths: Vec<String>,
    session_outcome: String,
    tool_names: HashMap<String, String>,
}

impl<'a> CodexStreamParser<'a> {
    fn new(session_id: &'a str) -> Self {
        Self {
            session_id,
            events: Vec::new(),
            sequence: 0,
            started_at: 0,
            ended_at: None,
            title: format!("Codex session {session_id}"),
            project_hint: None,
            workspace_paths: Vec::new(),
            session_outcome: "unknown".to_string(),
            tool_names: HashMap::new(),
        }
    }

    fn absorb(&mut self, line_offset: u64, val: &serde_json::Value) {
        let row_type = val.get("type").and_then(|v| v.as_str());

        if row_type == Some("session_meta") {
            if let Some(payload) = val.get("payload") {
                if let Some(cwd) = payload.get("cwd").and_then(|v| v.as_str()) {
                    if !cwd.is_empty() {
                        self.project_hint = Some(cwd.to_string());
                        self.workspace_paths.push(cwd.to_string());
                    }
                }
            }
            let ts = parse_ts(val.get("timestamp"));
            if self.started_at == 0 && ts > 0 {
                self.started_at = ts;
            }
            return;
        }

        if row_type == Some("event_msg") {
            if let Some(payload) = val.get("payload") {
                let event_type = payload.get("type").and_then(|v| v.as_str());
                if event_type == Some("task_complete") {
                    self.session_outcome = "completed".to_string();
                } else if event_type == Some("turn_aborted") {
                    self.session_outcome = "aborted".to_string();
                }
            }
            return;
        }

        if row_type == Some("response_item") {
            if let Some(payload) = val.get("payload") {
                let ptype = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let ts = parse_ts(val.get("timestamp"));
                if self.started_at == 0 && ts > 0 {
                    self.started_at = ts;
                }
                if ts > 0 {
                    self.ended_at = Some(ts);
                }

                let ev_id = payload
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .unwrap_or_else(|| format!("o{line_offset}"));
                let logical_key = make_logical_key(self.session_id, &ev_id);

                match ptype {
                    "message" => {
                        let role = payload
                            .get("role")
                            .and_then(|v| v.as_str())
                            .map(String::from);
                        let content = extract_text_blocks(payload.get("content"));
                        let is_user = role.as_deref() == Some("user");
                        if is_user && self.title.starts_with("Codex session") {
                            if let Some(t) = &content {
                                let first = t.lines().next().unwrap_or("").trim();
                                if !first.is_empty() {
                                    self.title = first.chars().take(80).collect();
                                }
                            }
                        }
                        self.sequence += 1;
                        self.events.push(NormalizedEvent {
                            logical_key,
                            sequence: self.sequence,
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
                        self.sequence += 1;
                        self.events.push(NormalizedEvent {
                            logical_key,
                            sequence: self.sequence,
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
                            self.tool_names
                                .insert(call_id.to_string(), name.to_string());
                        }
                        self.sequence += 1;
                        self.events.push(NormalizedEvent {
                            logical_key,
                            sequence: self.sequence,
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
                            .and_then(|call_id| self.tool_names.get(call_id))
                            .cloned();
                        let output = payload.get("output").map(|v| {
                            if v.is_string() {
                                v.as_str().unwrap_or("").to_string()
                            } else {
                                v.to_string()
                            }
                        });
                        self.sequence += 1;
                        self.events.push(NormalizedEvent {
                            logical_key,
                            sequence: self.sequence,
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
            return;
        }

        // Fallback for legacy flat CodexRecord
        if let Ok(record) = serde_json::from_value::<CodexRecord>(val.clone()) {
            if record.role.is_some() || record.text.is_some() {
                let ev_id = record.id.unwrap_or_else(|| format!("o{line_offset}"));
                let logical_key = make_logical_key(self.session_id, &ev_id);
                let ts = parse_ts(record.timestamp.as_ref());
                if self.started_at == 0 && ts > 0 {
                    self.started_at = ts;
                }
                if ts > 0 {
                    self.ended_at = Some(ts);
                }

                let kind = record.r#type.unwrap_or_else(|| "message".into());
                let role = record.role.clone();
                if role.as_deref() == Some("user") && self.title.starts_with("Codex session") {
                    if let Some(t) = &record.text {
                        let first = t.lines().next().unwrap_or("").trim();
                        if !first.is_empty() {
                            self.title = first.chars().take(80).collect();
                        }
                    }
                }

                self.sequence += 1;
                self.events.push(NormalizedEvent {
                    logical_key,
                    sequence: self.sequence,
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

    fn finish(self, session_id: &str) -> NormalizedTrajectory {
        NormalizedTrajectory {
            harness_id: HARNESS_ID.into(),
            native_session_id: session_id.into(),
            project_hint: self.project_hint,
            workspace_paths: self.workspace_paths,
            started_at: self.started_at,
            ended_at: self.ended_at,
            outcome: self.session_outcome,
            coverage: SourceCoverage::Complete,
            title: self.title,
            events: self.events,
        }
    }
}
