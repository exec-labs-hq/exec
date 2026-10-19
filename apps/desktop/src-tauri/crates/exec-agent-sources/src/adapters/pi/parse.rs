//! Parsing for Pi JSONL sessions.

use std::path::Path;

use super::fields::{extract_text_content, parse_ts, PiRecord};
use super::identity::{make_logical_key, DISPLAY_NAME, HARNESS_ID};
use crate::contracts::{NormalizedEvent, NormalizedTrajectory, SourceError};
use crate::coverage::SourceCoverage;
use crate::jsonl::for_each_json_line;

/// Who owns a session file. Pi, Prime Agent and Command Code all write Pi's session format,
/// so one parser reads them and this says which agent the result belongs to.
#[derive(Debug, Clone, Copy)]
pub struct PiFlavor {
    pub harness_id: &'static str,
    pub display_name: &'static str,
}

pub const PI: PiFlavor = PiFlavor {
    harness_id: HARNESS_ID,
    display_name: DISPLAY_NAME,
};

pub fn parse_pi_file(
    path: &Path,
    session_id: &str,
    start_offset: u64,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    parse_pi_format(path, session_id, start_offset, PI)
}

/// Parses a file in Pi's session format on behalf of `flavor`.
pub fn parse_pi_format(
    path: &Path,
    session_id: &str,
    start_offset: u64,
    flavor: PiFlavor,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    let mut events = Vec::new();
    let mut sequence: u32 = 0;
    let mut started_at: i64 = 0;
    let mut ended_at: Option<i64> = None;
    let default_title_prefix = format!("{} session", flavor.display_name);
    let mut title = format!("{default_title_prefix} {session_id}");
    let mut project_hint = None;
    let mut workspace_paths = Vec::new();

    let current_offset = for_each_json_line(path, start_offset, |line_offset, val| {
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
            return;
        }

        if row_type == Some("message") {
            let ev_id = val
                .get("id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .unwrap_or_else(|| format!("o{line_offset}"));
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
                    if title.starts_with(&default_title_prefix) {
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
            return;
        }

        // Every other typed row is Pi's own bookkeeping or text an extension injected: a
        // model change, a compaction, Prime Agent's memory digest, a commit hook's findings.
        // Nobody said any of it, so it is not part of the conversation. Only an untyped
        // legacy record goes on to the fallback below.
        if row_type.is_some() {
            return;
        }

        // Fallback for legacy flat PiRecord
        if let Ok(rec) = serde_json::from_value::<PiRecord>(val.clone()) {
            if rec.role.is_some() || rec.content.is_some() {
                let ev_id = rec.id.unwrap_or_else(|| format!("o{line_offset}"));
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

                if rec.role.as_deref() == Some("user") && title.starts_with(&default_title_prefix) {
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
    })?;

    let trajectory = NormalizedTrajectory {
        harness_id: flavor.harness_id.into(),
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
