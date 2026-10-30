//! Bounded payload reads for the live delivery pump.

use rusqlite::{params, Connection};

use super::message_rows::{read_message, MessageRow, COLUMNS};
use crate::store::db_error;

/// Pending payloads, oldest first. Delivered history never consumes the page.
pub fn undelivered_messages(
    connection: &Connection,
    to_worker_id: &str,
    limit: i64,
) -> Result<Vec<(MessageRow, Option<i64>)>, String> {
    pending_messages(connection, to_worker_id, limit, false)
}

/// Wake-worthy payloads only: quiet progress must never occupy their bounded page.
pub fn undelivered_wake_messages(
    connection: &Connection,
    to_worker_id: &str,
    limit: i64,
) -> Result<Vec<(MessageRow, Option<i64>)>, String> {
    pending_messages(connection, to_worker_id, limit, true)
}

fn pending_messages(
    connection: &Connection,
    to_worker_id: &str,
    limit: i64,
    wake_only: bool,
) -> Result<Vec<(MessageRow, Option<i64>)>, String> {
    connection
        .prepare(&format!(
            "SELECT {COLUMNS}, interrupt_started_at_ms FROM orchestration_messages
             WHERE to_worker_id = ?1 AND delivered_at_ms IS NULL
               AND (?3 = 0 OR kind NOT IN ('status', 'hint')
                    OR (from_kind = 'system' AND event = 'settled'))
             ORDER BY run_seq LIMIT ?2"
        ))
        .map_err(db_error)?
        .query_map(params![to_worker_id, limit, wake_only], |row| {
            Ok((read_message(row)?, row.get("interrupt_started_at_ms")?))
        })
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)
}
