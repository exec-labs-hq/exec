//! Each agent's read cursor over the messages addressed to it.
//!
//! A message is unread while its run sequence is above the recipient's cursor.
//! Reading is a cursor, not a queue: asking again with the same cursor returns
//! the same entries, so a reply that was lost is simply asked for again.

use rusqlite::{params, Connection};

use super::message_rows::{messages_after, MessageRow};
use crate::store::db_error;

/// The inbox cursor of the recipient bound to `?1`, or zero before its first read.
pub(super) const CURSOR: &str =
    "COALESCE((SELECT acked_through FROM orchestration_inboxes WHERE worker_id = ?1), 0)";

/// One page of an agent's messages.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxPage {
    /// Messages after the cursor the caller passed, oldest first.
    pub entries: Vec<MessageRow>,
    /// Messages above the agent's acknowledged cursor, whether or not they are in `entries`.
    pub unread: i64,
    /// Whether more messages follow `entries`.
    pub has_more: bool,
    /// What to pass next: the last returned sequence, or the cursor that was passed.
    pub cursor: i64,
}

/// How many messages addressed to `worker_id` it has not acknowledged.
pub fn unread_count(connection: &Connection, worker_id: &str) -> Result<i64, String> {
    connection
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM orchestration_messages
                 WHERE to_worker_id = ?1 AND run_seq > {CURSOR}"
            ),
            params![worker_id],
            |row| row.get(0),
        )
        .map_err(db_error)
}

/// How many unread orders, questions, answers, and results wait for `worker_id`.
///
/// These are never dropped, so this is the number that must stay bounded: past
/// `INBOX_BACKLOG_MAX` the agent has to read before it delegates more.
pub fn pinned_unread_count(connection: &Connection, worker_id: &str) -> Result<i64, String> {
    connection
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM orchestration_messages
                 WHERE to_worker_id = ?1 AND run_seq > {CURSOR}
                   AND kind IN ('directive', 'question', 'answer', 'result')"
            ),
            params![worker_id],
            |row| row.get(0),
        )
        .map_err(db_error)
}

/// The cursor `worker_id` has acknowledged through, zero before its first read.
pub fn acked_through(connection: &Connection, worker_id: &str) -> Result<i64, String> {
    connection
        .query_row(&format!("SELECT {CURSOR}"), params![worker_id], |row| {
            row.get(0)
        })
        .map_err(db_error)
}

/// Acknowledge every message to `worker_id` up to `through_seq`.
///
/// The cursor only moves forward, and never past the newest message that exists,
/// so an agent cannot pre-acknowledge a message that has not been written yet.
/// Returns the cursor after the call.
pub fn acknowledge_through(
    connection: &Connection,
    worker_id: &str,
    through_seq: i64,
    now_ms: i64,
) -> Result<i64, String> {
    let current = acked_through(connection, worker_id)?;
    let newest: i64 = connection
        .query_row(
            "SELECT COALESCE(MAX(run_seq), 0) FROM orchestration_messages WHERE to_worker_id = ?1",
            params![worker_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let target = through_seq.min(newest);
    if target <= current {
        return Ok(current);
    }
    connection
        .execute(
            "INSERT INTO orchestration_inboxes(worker_id, acked_through, updated_at_ms)
             VALUES(?1, ?2, ?3)
             ON CONFLICT(worker_id) DO UPDATE SET
               acked_through = excluded.acked_through, updated_at_ms = excluded.updated_at_ms",
            params![worker_id, target, now_ms],
        )
        .map_err(db_error)?;
    Ok(target)
}

/// Acknowledge through `since`, then return up to `limit` messages after it.
pub fn read_inbox(
    connection: &Connection,
    worker_id: &str,
    since: i64,
    limit: i64,
    now_ms: i64,
) -> Result<InboxPage, String> {
    let acknowledged = acknowledge_through(connection, worker_id, since, now_ms)?;
    // A cursor that names a message that does not exist yet reads from the newest one.
    let after = since.clamp(0, acknowledged);
    let limit = limit.max(0);
    let mut entries = messages_after(connection, worker_id, after, limit + 1)?;
    let has_more = entries.len() as i64 > limit;
    entries.truncate(limit as usize);
    let cursor = entries.last().map_or(after, |entry| entry.run_seq);
    Ok(InboxPage {
        entries,
        unread: unread_count(connection, worker_id)?,
        has_more,
        cursor,
    })
}
