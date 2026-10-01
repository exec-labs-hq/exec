//! Parsing for Factory Droid JSONL sessions.

use serde::Deserialize;
use std::fs::File;
use std::io::{BufReader, Seek, SeekFrom};
use std::path::Path;

use super::identity::{make_logical_key, HARNESS_ID};
use crate::contracts::{NormalizedEvent, NormalizedTrajectory, SourceError};
use crate::coverage::SourceCoverage;
use crate::limits::MAX_JSONL_LINE_BYTES;

#[derive(Debug, Deserialize)]
pub struct DroidRecord {
    pub id: Option<String>,
    pub timestamp: Option<i64>,
    pub r#type: Option<String>,
    pub sender: Option<String>,
    pub message: Option<String>,
    pub tool: Option<String>,
    pub output: Option<String>,
}

pub fn parse_droid_file(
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
    let mut title = format!("Droid session {session_id}");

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

        if let Ok(rec) = serde_json::from_str::<DroidRecord>(trimmed) {
            // Drop thinking or internal reminders
            let ev_type = rec.r#type.unwrap_or_else(|| "message".into());
            if ev_type == "thinking" || ev_type == "internal_reminder" {
                continue;
            }

            let ev_id = rec.id.unwrap_or_else(|| format!("ev-{sequence}"));
            let logical_key = make_logical_key(session_id, &ev_id);
            let ts = crate::limits::normalize_epoch_ms(rec.timestamp.unwrap_or(0));
            if started_at == 0 && ts > 0 {
                started_at = ts;
            }
            if ts > 0 {
                ended_at = Some(ts);
            }

            let sender = rec.sender.as_deref().unwrap_or("assistant");
            if sender == "user" && title.starts_with("Droid session") {
                if let Some(m) = &rec.message {
                    let first = m.lines().next().unwrap_or("").trim();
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
                event_kind: ev_type,
                role: rec.sender,
                tool_name: rec.tool,
                visible_content: rec.message,
                result_summary: rec.output,
                outcome: None,
                metadata_json: None,
                truncated: false,
            });
        }
    }

    let trajectory = NormalizedTrajectory {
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
    };

    Ok((trajectory, current_offset))
}
