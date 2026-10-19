//! Reading OpenCode's `opencode.db`.
//!
//! A session is a row in `session`; its messages are rows in `message` (the role is in
//! `data`) and each message's content is rows in `part`: text, reasoning, tool calls with
//! their result, and bookkeeping. Part rows can be megabytes, so the text a session needs
//! is cut to size inside the query and a whole part is never loaded.
//!
//! The cursor is the newest `session.time_updated` seen. A session that gained messages is
//! read again in full; events are keyed by part id, so already stored ones are recognised.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use rusqlite::{params, Connection, OpenFlags, Row};

use super::identity::{DISPLAY_NAME, HARNESS_ID};
use crate::contracts::{NormalizedTrajectory, SourceError};
use crate::cursor::SourceCursor;
use crate::session::SessionBuilder;
use crate::values::{tool_input_summary, TOOL_TARGET_KEYS};

/// Longest text, tool output or tool error taken from one part, in characters.
const MAX_PART_CHARS: i64 = 20_000;

/// The title OpenCode gives a session until it has a real one.
const PLACEHOLDER_TITLE_PREFIX: &str = "New session - ";

const CURSOR_TABLE: &str = "session";

pub fn read_opencode_db(
    db_path: &std::path::Path,
    cursor: Option<&SourceCursor>,
    cancelled: &AtomicBool,
    on_trajectory: &mut dyn FnMut(NormalizedTrajectory) -> Result<(), SourceError>,
) -> Result<Option<SourceCursor>, SourceError> {
    if !db_path.is_file() {
        return Ok(cursor.cloned());
    }
    // A database is queried in bounded pieces, so the whole-file size limit that protects
    // in-memory parsing does not apply. A cursor of another kind is from before OpenCode
    // moved to SQLite: scan from the start, and let event keys recognise what is stored.
    let since = match cursor {
        Some(SourceCursor::SqliteHighWater { last_timestamp, .. }) => *last_timestamp,
        _ => 0,
    };

    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(Duration::from_secs(2))?;
    if !has_conversation_tables(&conn)? {
        return Ok(cursor.cloned());
    }

    let sessions = sessions_since(&conn, since)?;
    let mut newest = since;
    for session in &sessions {
        if cancelled.load(Ordering::SeqCst) {
            break;
        }
        if let Some(trajectory) = read_session(&conn, session)? {
            on_trajectory(trajectory)?;
        }
        newest = newest.max(session.updated_at);
    }

    Ok(if newest > 0 {
        Some(SourceCursor::SqliteHighWater {
            table: CURSOR_TABLE.into(),
            last_id: 0,
            last_timestamp: newest,
        })
    } else {
        cursor.cloned()
    })
}

struct SessionRow {
    id: String,
    directory: String,
    title: String,
    updated_at: i64,
}

fn has_conversation_tables(conn: &Connection) -> Result<bool, SourceError> {
    let found: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('session', 'message', 'part')",
        [],
        |row| row.get(0),
    )?;
    Ok(found == 3)
}

/// Top-level sessions updated after `since`, oldest first. Sub-sessions (a task an agent
/// handed to another agent) are internal and reach the parent as tool results. Any later
/// activity moves a session's `time_updated` past the cursor, and the session is then read
/// again in full, so nothing is lost by not reading the cursor's own session twice.
fn sessions_since(conn: &Connection, since: i64) -> Result<Vec<SessionRow>, SourceError> {
    let mut stmt = conn.prepare(
        "SELECT id, directory, title, time_updated FROM session
         WHERE parent_id IS NULL AND time_updated > ?1
         ORDER BY time_updated, id",
    )?;
    let rows = stmt.query_map(params![since], |row| {
        Ok(SessionRow {
            id: row.get(0)?,
            directory: row.get(1)?,
            title: row.get(2)?,
            updated_at: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// The session as a trajectory, or `None` when it holds no conversation yet.
fn read_session(
    conn: &Connection,
    row: &SessionRow,
) -> Result<Option<NormalizedTrajectory>, SourceError> {
    let mut session = SessionBuilder::new(HARNESS_ID, DISPLAY_NAME, &row.id);
    session.workspace(&row.directory);
    if !row.title.starts_with(PLACEHOLDER_TITLE_PREFIX) {
        session.title(&row.title);
    }

    let mut stmt = conn.prepare_cached(&parts_query())?;
    let mut parts = stmt.query(params![row.id, MAX_PART_CHARS])?;
    while let Some(part) = parts.next()? {
        read_part(&mut session, &Part::from_row(part)?);
    }
    Ok((session.event_count() > 0).then(|| session.finish()))
}

/// One part with the message role it belongs to. Text-like columns are already cut.
struct Part {
    id: String,
    at: i64,
    role: Option<String>,
    kind: Option<String>,
    text: Option<String>,
    synthetic: bool,
    tool: Option<String>,
    status: Option<String>,
    output: Option<String>,
    error: Option<String>,
    target: Option<String>,
}

impl Part {
    fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            at: row.get(1)?,
            role: row.get(2)?,
            kind: row.get(3)?,
            text: row.get(4)?,
            synthetic: row.get::<_, Option<i64>>(5)?.unwrap_or(0) != 0,
            tool: row.get(6)?,
            status: row.get(7)?,
            output: row.get(8)?,
            error: row.get(9)?,
            target: row.get(10)?,
        })
    }
}

fn read_part(session: &mut SessionBuilder, part: &Part) {
    match part.kind.as_deref() {
        Some("text") if !part.synthetic => {
            let Some(text) = part.text.as_deref() else {
                return;
            };
            if part.role.as_deref() == Some("user") {
                session.user(&part.id, part.at, text);
            } else {
                session.assistant(&part.id, part.at, text);
            }
        }
        Some("tool") => {
            let Some(name) = part.tool.as_deref() else {
                return;
            };
            let summary = part
                .target
                .as_deref()
                .and_then(|target| tool_input_summary(&serde_json::Value::String(target.into())));
            session.tool_use(&part.id, part.at, name, summary.as_deref());
            let key = format!("{}:result", part.id);
            match part.status.as_deref() {
                Some("completed") => {
                    session.tool_result(&key, part.at, part.output.as_deref(), false)
                }
                Some("error") => session.tool_result(
                    &key,
                    part.at,
                    part.error.as_deref().or(part.output.as_deref()),
                    true,
                ),
                _ => {}
            }
        }
        _ => {}
    }
}

/// Every needed field is read with `json_extract`, so only the cut text leaves SQLite.
/// `?1` is the session id and `?2` the longest text kept. The target of a tool call is the
/// first of [`TOOL_TARGET_KEYS`] its input has; the keys are constants, not user input.
fn parts_query() -> String {
    let target = TOOL_TARGET_KEYS
        .iter()
        .map(|key| format!("json_extract(p.data, '$.state.input.{key}')"))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "SELECT p.id, p.time_created, json_extract(m.data, '$.role'),
                json_extract(p.data, '$.type'),
                substr(CAST(json_extract(p.data, '$.text') AS TEXT), 1, ?2),
                json_extract(p.data, '$.synthetic'),
                json_extract(p.data, '$.tool'),
                json_extract(p.data, '$.state.status'),
                substr(CAST(json_extract(p.data, '$.state.output') AS TEXT), 1, ?2),
                substr(CAST(json_extract(p.data, '$.state.error') AS TEXT), 1, ?2),
                substr(CAST(COALESCE({target}) AS TEXT), 1, 400)
         FROM part p JOIN message m ON m.id = p.message_id
         WHERE p.session_id = ?1 AND json_valid(p.data) AND json_valid(m.data)
         ORDER BY p.time_created, p.id"
    )
}
