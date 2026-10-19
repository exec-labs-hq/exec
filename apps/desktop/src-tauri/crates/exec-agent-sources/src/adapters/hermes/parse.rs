//! Reading Hermes state.db safely in read-only mode.

use rusqlite::{params, Connection, OpenFlags};
use std::path::Path;

use super::identity::HARNESS_ID;
use super::message::{self, Row};
use crate::contracts::{NormalizedTrajectory, SourceError};
use crate::coverage::SourceCoverage;
use crate::cursor::SourceCursor;

/// Longest text or tool-call column read from one `messages` row, in characters.
const MAX_COLUMN_CHARS: i64 = 20_000;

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

    let folders_known = sessions_have_folders(&conn);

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

    // Only closed, compile-time fragments are interpolated: the timestamp column is one of two
    // known names, and each optional tool column is either itself or NULL, depending on
    // whether this database has it. Nothing read from the database reaches the query text.
    let ts = match ts_column {
        HermesTimestampColumn::Timestamp => "timestamp",
        HermesTimestampColumn::CreatedAt => "created_at",
    };
    let optional = |name: &'static str| {
        if column_names.iter().any(|column| column == name) {
            name
        } else {
            "NULL"
        }
    };
    let optional_capped = |name: &'static str| {
        if column_names.iter().any(|column| column == name) {
            format!("substr({name}, 1, {MAX_COLUMN_CHARS})")
        } else {
            "NULL".to_string()
        }
    };
    let query_with_cursor = cursor_ts > 0;
    let filter = if query_with_cursor {
        format!(" WHERE {ts} > ?1")
    } else {
        String::new()
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT id, session_id, role, substr(content, 1, {MAX_COLUMN_CHARS}), {ts}, {}, {} FROM messages{filter} ORDER BY {ts} ASC",
        optional_capped("tool_calls"),
        optional("tool_name"),
    ))?;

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
        let tool_calls: Option<String> = row.get(5)?;
        let tool_name: Option<String> = row.get(6)?;
        let raw_ts: f64 = row.get(4).unwrap_or(0.0);
        let ts = normalize_timestamp(raw_ts);
        let raw_cursor_ts = raw_ts.ceil() as i64;
        if raw_cursor_ts > max_raw_ts {
            max_raw_ts = raw_cursor_ts;
        }

        if session_id != current_session_id && !current_events.is_empty() {
            let workspace_paths = session_folders(&conn, folders_known, &current_session_id);
            trajectories.push(NormalizedTrajectory {
                harness_id: HARNESS_ID.into(),
                native_session_id: current_session_id.clone(),
                project_hint: workspace_paths.first().cloned(),
                workspace_paths,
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

        current_events.extend(message::events(
            &current_session_id,
            &msg_id,
            ts,
            &mut seq,
            &Row {
                role: &role,
                content: content.as_deref(),
                tool_calls: tool_calls.as_deref(),
                tool_name: tool_name.as_deref(),
            },
        ));
    }

    if !current_events.is_empty() {
        let workspace_paths = session_folders(&conn, folders_known, &current_session_id);
        trajectories.push(NormalizedTrajectory {
            harness_id: HARNESS_ID.into(),
            native_session_id: current_session_id.clone(),
            project_hint: workspace_paths.first().cloned(),
            workspace_paths,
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

/// Whether `sessions` records the folders a session ran in. Older Hermes databases do not.
fn sessions_have_folders(conn: &Connection) -> bool {
    let Ok(mut stmt) = conn.prepare("PRAGMA table_info(sessions)") else {
        return false;
    };
    let Ok(columns) = stmt.query_map([], |row| row.get::<_, String>(1)) else {
        return false;
    };
    let columns: Vec<String> = columns.flatten().collect();
    ["cwd", "git_repo_root"]
        .iter()
        .all(|wanted| columns.iter().any(|column| column == wanted))
}

/// The folders a session ran in, working folder first, then the repository root when it
/// differs. Optional context: a lookup that fails or finds nothing gives no folders.
fn session_folders(conn: &Connection, available: bool, session_id: &str) -> Vec<String> {
    if !available {
        return Vec::new();
    }
    let row = conn.query_row(
        "SELECT cwd, git_repo_root FROM sessions WHERE id = ?1",
        params![session_id],
        |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
            ))
        },
    );
    let Ok((cwd, git_root)) = row else {
        return Vec::new();
    };
    let mut folders: Vec<String> = Vec::new();
    for folder in [cwd, git_root].into_iter().flatten() {
        let folder = folder.trim().to_string();
        if !folder.is_empty() && !folders.contains(&folder) {
            folders.push(folder);
        }
    }
    folders
}

fn normalize_timestamp(raw: f64) -> i64 {
    if raw > 0.0 && raw < 100_000_000_000.0 {
        (raw * 1_000.0).round() as i64
    } else {
        raw.round() as i64
    }
}
