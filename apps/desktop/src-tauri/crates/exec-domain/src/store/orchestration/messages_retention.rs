//! Retention: what the ledger forgets, and what it must never forget.
//!
//! [`prune_run_messages`] works one Run at a time, and a pass deletes at most
//! [`PRUNE_BATCH`] rows of each kind, so it never holds the writer for long.

use rusqlite::{params, Connection};

use crate::orchestration::delegation_policy::{PRUNE_BATCH, RUN_MESSAGES_MAX, STATUS_RETENTION_MS};
use crate::store::db_error;

/// A message the ledger must keep even after it has been read, for the message `m`.
///
/// - a question nobody has answered;
/// - the result of a worker that is still finishing, because a repeat of that
///   send is answered from this row.
///
/// An unread message needs no clause here: only acknowledged rows are ever
/// candidates, so one the reader has not seen cannot be deleted.
const PINNED: &str = "(
    (m.kind = 'question' AND m.resolved_at_ms IS NULL)
    OR (m.kind = 'result' AND EXISTS(
         SELECT 1 FROM orchestration_workers AS sender
         WHERE sender.id = m.from_worker_id AND sender.state IN ('starting', 'active')))
)";

/// A message its recipient has read.
const ACKNOWLEDGED: &str = "m.run_seq <= COALESCE(
    (SELECT acked_through FROM orchestration_inboxes WHERE worker_id = m.to_worker_id), 0)";

/// Forget old read status and, past the per-Run cap, the oldest read unpinned
/// messages. Returns how many rows were deleted.
pub fn prune_run_messages(
    connection: &Connection,
    run_id: &str,
    now_ms: i64,
) -> Result<usize, String> {
    let stale_status = connection
        .execute(
            &format!(
                "DELETE FROM orchestration_messages WHERE message_id IN (
                   SELECT m.message_id FROM orchestration_messages AS m
                   WHERE m.run_id = ?1 AND m.kind = 'status' AND m.created_at_ms < ?2
                     AND {ACKNOWLEDGED}
                   ORDER BY m.run_seq LIMIT ?3)"
            ),
            params![run_id, now_ms - STATUS_RETENTION_MS, PRUNE_BATCH],
        )
        .map_err(db_error)?;
    let kept: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM orchestration_messages WHERE run_id = ?1",
            params![run_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let excess = (kept - RUN_MESSAGES_MAX).clamp(0, PRUNE_BATCH);
    if excess == 0 {
        return Ok(stale_status);
    }
    let over_cap = connection
        .execute(
            &format!(
                "DELETE FROM orchestration_messages WHERE message_id IN (
                   SELECT m.message_id FROM orchestration_messages AS m
                   WHERE m.run_id = ?1 AND {ACKNOWLEDGED} AND NOT {PINNED}
                   ORDER BY m.run_seq LIMIT ?2)"
            ),
            params![run_id, excess],
        )
        .map_err(db_error)?;
    Ok(stale_status + over_cap)
}
