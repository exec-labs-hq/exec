//! Bounded, cursor-paged reads of one session's events.

use rusqlite::{params_from_iter, types::Value, Connection, OptionalExtension};

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::responses::TrajectoryDetail;
use exec_memory_protocol::types::TrajectoryEventRecord;

use super::{get_trajectory, mapper::normalize_ts_ms};

/// A page when the caller names no size.
pub const DEFAULT_EVENT_PAGE: usize = 20;
/// The most events one response may carry, whatever the caller asks for.
pub const MAX_EVENT_PAGE: usize = 100;
/// Longest event text sent to a reader. Ingest keeps up to 1 MiB per event and the
/// full text stays stored; this only bounds what one response carries.
pub const EVENT_CONTENT_MAX_CHARS: usize = 100_000;
// Read at most four bytes per Unicode scalar plus one lookahead scalar. SQLite
// TEXT substr/length stop at NUL, so the SQL read uses bytes and Rust clips chars.
const EVENT_CONTENT_READ_BYTES: usize = (EVENT_CONTENT_MAX_CHARS + 1) * 4;
/// Event text one page may carry. A response frame is 4 MiB and JSON escaping can
/// grow text sixfold, so this leaves room for that and for the other fields.
/// A single event is at most `EVENT_CONTENT_MAX_CHARS`, always below this budget.
pub const PAGE_CONTENT_BUDGET_BYTES: usize = 512 * 1024;

/// One page of a session. The session record is read with the first page only;
/// later pages would repeat a count over every event for nothing.
pub fn get_trajectory_page(
    conn: &Connection,
    trajectory_id: &str,
    limit: Option<usize>,
    cursor: Option<&str>,
) -> Result<TrajectoryDetail, MemoryProtocolError> {
    let trajectory = if cursor.is_none() {
        Some(get_trajectory(conn, trajectory_id)?)
    } else {
        ensure_exists(conn, trajectory_id)?;
        None
    };
    let (events, next_cursor) = get_trajectory_events(conn, trajectory_id, limit, cursor)?;
    Ok(TrajectoryDetail {
        trajectory,
        events,
        next_cursor,
    })
}

/// Reads one page of active events in `(sequence, id)` order.
///
/// A session can hold tens of thousands of events, so no caller gets all of
/// them at once. The cursor is the last returned `sequence:id`; keyset paging
/// stays correct and cheap as events are appended, which an offset would not.
/// A page ends at `limit` events or at the content budget, whichever is first,
/// and always holds at least one event so paging cannot stall.
pub fn get_trajectory_events(
    conn: &Connection,
    trajectory_id: &str,
    limit: Option<usize>,
    cursor: Option<&str>,
) -> Result<(Vec<TrajectoryEventRecord>, Option<String>), MemoryProtocolError> {
    let limit = limit.unwrap_or(DEFAULT_EVENT_PAGE).clamp(1, MAX_EVENT_PAGE);
    let mut sql = format!(
        "SELECT id, trajectory_id, logical_key, sequence, occurred_at, event_kind, role, tool_name,
                substr(CAST(content_redacted AS BLOB), 1, {EVENT_CONTENT_READ_BYTES}),
                truncated,
                story_role, story_role_source
         FROM trajectory_events WHERE trajectory_id = ? AND is_active = 1"
    );
    let mut values = vec![Value::from(trajectory_id.to_string())];
    if let Some(cursor) = cursor {
        let (sequence, id) = parse_cursor(cursor)?;
        // A row value keeps the (trajectory_id, sequence) index usable for the seek.
        sql.push_str(" AND (sequence, id) > (?, ?)");
        values.push(Value::from(sequence));
        values.push(Value::from(id));
    }
    // One extra row says whether another page exists without a second count query.
    sql.push_str(" ORDER BY sequence ASC, id ASC LIMIT ?");
    values.push(Value::from(limit as i64 + 1));

    let mut stmt = conn.prepare(&sql).map_err(internal)?;
    let rows = stmt
        .query_map(params_from_iter(values), |row| {
            let sequence: i64 = row.get(3)?;
            let truncated: i64 = row.get(9)?;
            let (content_redacted, clipped) = clip_content(row.get(8)?)?;
            Ok(TrajectoryEventRecord {
                id: row.get(0)?,
                trajectory_id: row.get(1)?,
                logical_key: row.get(2)?,
                sequence: sequence as u32,
                occurred_at: normalize_ts_ms(row.get(4)?),
                event_kind: row.get(5)?,
                role: row.get(6)?,
                tool_name: row.get(7)?,
                content_redacted,
                result_summary: None,
                outcome: None,
                truncated: truncated != 0 || clipped,
                story_role: row.get(10)?,
                story_role_source: row.get(11)?,
            })
        })
        .map_err(internal)?;
    let mut events = rows.collect::<Result<Vec<_>, _>>().map_err(internal)?;

    let fetched = events.len();
    let kept = within_budget(&events[..fetched.min(limit)]);
    events.truncate(kept);
    let next_cursor = if kept < fetched {
        events
            .last()
            .map(|last| format!("{}:{}", last.sequence, last.id))
    } else {
        None
    };
    Ok((events, next_cursor))
}

fn clip_content(bytes: Option<Vec<u8>>) -> rusqlite::Result<(Option<String>, bool)> {
    let Some(bytes) = bytes else {
        return Ok((None, false));
    };
    let text = match std::str::from_utf8(&bytes) {
        Ok(text) => text,
        // The bounded SQL byte slice may end inside its last scalar. That scalar
        // is beyond the character cap; retain the valid prefix for clipping.
        Err(error) if error.error_len().is_none() && bytes.len() == EVENT_CONTENT_READ_BYTES => {
            std::str::from_utf8(&bytes[..error.valid_up_to()]).map_err(content_error)?
        }
        Err(error) => return Err(content_error(error)),
    };
    let end = text
        .char_indices()
        .nth(EVENT_CONTENT_MAX_CHARS)
        .map(|(end, _)| end);
    Ok((
        Some(text[..end.unwrap_or(text.len())].to_string()),
        end.is_some(),
    ))
}

fn content_error(error: std::str::Utf8Error) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(8, rusqlite::types::Type::Blob, Box::new(error))
}

/// How many leading events fit the page budget; never fewer than one.
fn within_budget(events: &[TrajectoryEventRecord]) -> usize {
    let mut used = 0;
    for (index, event) in events.iter().enumerate() {
        used += event.content_redacted.as_deref().map_or(0, str::len);
        if used > PAGE_CONTENT_BUDGET_BYTES && index > 0 {
            return index;
        }
    }
    events.len()
}

/// A malformed cursor is refused: silently restarting would repeat events forever.
fn parse_cursor(cursor: &str) -> Result<(i64, String), MemoryProtocolError> {
    cursor
        .split_once(':')
        .and_then(|(sequence, id)| Some((sequence.parse::<i64>().ok()?, id.to_string())))
        .ok_or_else(|| MemoryProtocolError::InvalidRequest("Invalid event cursor".into()))
}

fn ensure_exists(conn: &Connection, trajectory_id: &str) -> Result<(), MemoryProtocolError> {
    conn.query_row(
        "SELECT 1 FROM trajectories WHERE id = ?1",
        [trajectory_id],
        |_| Ok(()),
    )
    .optional()
    .map_err(internal)?
    .ok_or_else(|| MemoryProtocolError::NotFound(format!("Trajectory {trajectory_id} not found")))
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
