//! Reading Hermes state.db safely in read-only mode.

use rusqlite::{params, Connection, OpenFlags};
use std::path::Path;

use super::identity::{make_logical_key, HARNESS_ID};
use crate::contracts::{NormalizedEvent, NormalizedTrajectory, SourceError};
use crate::coverage::SourceCoverage;
use crate::cursor::SourceCursor;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HermesTimestampColumn {
    Timestamp,
    CreatedAt,
}

pub fn read_hermes_db(db_path: &Path) -> Result<Vec<NormalizedTrajectory>, SourceError> {
    let (trajectories, _) = read_hermes_db_with_cursor(db_path, None)?;
    Ok(trajectories)
}

pub fn read_hermes_db_with_cursor(
    db_path: &Path,
    cursor: Option<&SourceCursor>,
) -> Result<(Vec<NormalizedTrajectory>, Option<SourceCursor>), SourceError> {
    if !db_path.is_file() {
        return Ok((Vec::new(), None));
    }

    let file = std::fs::File::open(db_path)?;
    crate::limits::check_file_size(&file, crate::limits::MAX_SOURCE_FILE_BYTES, db_path)?;

    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;

    // Check if expected tables exist
    let table_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='messages'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .map(|c| c > 0)
        .unwrap_or(false);

    if !table_exists {
        return Ok((Vec::new(), None));
    }

    // Inspect columns of the messages table via PRAGMA table_info
    let mut pragma_stmt = conn.prepare("PRAGMA table_info(messages)")?;
    let column_names: Vec<String> = pragma_stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;

    let has_id = column_names.iter().any(|c| c == "id");
    let has_session_id = column_names.iter().any(|c| c == "session_id");
    let has_role = column_names.iter().any(|c| c == "role");
    let has_content = column_names.iter().any(|c| c == "content");
    let has_timestamp = column_names.iter().any(|c| c == "timestamp");
    let has_created_at = column_names.iter().any(|c| c == "created_at");

    if !has_id || !has_session_id || !has_role || !has_content {
        return Err(SourceError::UnsupportedSchema(
            "Hermes table 'messages' is missing required columns (expected id, session_id, role, content)".to_string(),
        ));
    }

    let ts_column = match (has_timestamp, has_created_at) {
        (true, _) => HermesTimestampColumn::Timestamp,
        (false, true) => HermesTimestampColumn::CreatedAt,
        (false, false) => {
            return Err(SourceError::UnsupportedSchema(
                "Hermes table 'messages' lacks a supported timestamp column (expected 'timestamp' or 'created_at')".to_string(),
            ));
        }
    };

    let cursor_ts = match cursor {
        None => 0_i64,
        Some(SourceCursor::SqliteHighWater { last_timestamp, .. }) => *last_timestamp,
        Some(other) => {
            return Err(SourceError::InvalidCursor(format!(
                "Hermes requires SqliteHighWater cursor, got {}",
                other.kind_str()
            )));
        }
    };

    // Use allowlisted static queries strictly determined by column existence and cursor presence
    let (mut stmt, query_with_cursor) = match (ts_column, cursor_ts > 0) {
        (HermesTimestampColumn::Timestamp, true) => (
            conn.prepare(
                "SELECT id, session_id, role, content, timestamp FROM messages WHERE timestamp > ?1 ORDER BY timestamp ASC",
            )?,
            true,
        ),
        (HermesTimestampColumn::Timestamp, false) => (
            conn.prepare(
                "SELECT id, session_id, role, content, timestamp FROM messages ORDER BY timestamp ASC",
            )?,
            false,
        ),
        (HermesTimestampColumn::CreatedAt, true) => (
            conn.prepare(
                "SELECT id, session_id, role, content, created_at FROM messages WHERE created_at > ?1 ORDER BY created_at ASC",
            )?,
            true,
        ),
        (HermesTimestampColumn::CreatedAt, false) => (
            conn.prepare(
                "SELECT id, session_id, role, content, created_at FROM messages ORDER BY created_at ASC",
            )?,
            false,
        ),
    };

    let mut trajectories = Vec::new();
    let mut current_session_id = String::new();
    let mut current_events = Vec::new();
    let mut started_at = 0;
    let mut ended_at = 0;
    let mut title = String::new();
    let mut max_raw_ts = cursor_ts;

    let mut rows = if query_with_cursor {
        stmt.query(params![cursor_ts])?
    } else {
        stmt.query([])?
    };

    let mut seq: u32 = 0;
    while let Some(row) = rows.next()? {
        let msg_id = row
            .get::<_, String>(0)
            .or_else(|_| row.get::<_, i64>(0).map(|value| value.to_string()))?;
        let session_id: String = row.get(1)?;
        let role: String = row.get(2)?;
        let content: Option<String> = row.get(3)?;
        let raw_ts: f64 = row.get(4).unwrap_or(0.0);
        let ts = normalize_timestamp(raw_ts);
        let raw_cursor_ts = raw_ts.floor() as i64;
        if raw_cursor_ts > max_raw_ts {
            max_raw_ts = raw_cursor_ts;
        }

        if session_id != current_session_id && !current_events.is_empty() {
            trajectories.push(NormalizedTrajectory {
                harness_id: HARNESS_ID.into(),
                native_session_id: current_session_id.clone(),
                project_hint: None,
                workspace_paths: Vec::new(),
                started_at,
                ended_at: Some(ended_at),
                outcome: "unknown".into(),
                coverage: SourceCoverage::Complete,
                title: if title.is_empty() {
                    format!("Hermes session {current_session_id}")
                } else {
                    title.clone()
                },
                events: std::mem::take(&mut current_events),
            });
            seq = 0;
            started_at = ts;
            title.clear();
        }

        if current_events.is_empty() {
            started_at = ts;
            current_session_id = session_id.clone();
        }
        ended_at = ts;

        if role == "user" && title.is_empty() {
            if let Some(c) = &content {
                title = c.lines().next().unwrap_or("").chars().take(80).collect();
            }
        }

        seq += 1;
        let logical_key = make_logical_key(&current_session_id, &msg_id);
        current_events.push(NormalizedEvent {
            logical_key,
            sequence: seq,
            occurred_at: ts,
            event_kind: "message".into(),
            role: Some(role),
            tool_name: None,
            visible_content: content,
            result_summary: None,
            outcome: None,
            metadata_json: None,
            truncated: false,
        });
    }

    if !current_events.is_empty() {
        trajectories.push(NormalizedTrajectory {
            harness_id: HARNESS_ID.into(),
            native_session_id: current_session_id.clone(),
            project_hint: None,
            workspace_paths: Vec::new(),
            started_at,
            ended_at: Some(ended_at),
            outcome: "unknown".into(),
            coverage: SourceCoverage::Complete,
            title: if title.is_empty() {
                format!("Hermes session {current_session_id}")
            } else {
                title
            },
            events: current_events,
        });
    }

    let new_cursor = if max_raw_ts > 0 {
        Some(SourceCursor::SqliteHighWater {
            table: "messages".into(),
            last_id: 0,
            last_timestamp: max_raw_ts,
        })
    } else {
        cursor.cloned()
    };

    Ok((trajectories, new_cursor))
}

fn normalize_timestamp(raw: f64) -> i64 {
    if raw > 0.0 && raw < 100_000_000_000.0 {
        (raw * 1_000.0).round() as i64
    } else {
        raw.round() as i64
    }
}
