//! A receipt only serves an immediate retry, so completed operations expire.
use super::note_runtime::internal;
use exec_memory_protocol::MemoryProtocolError;
use rusqlite::{Connection, TransactionBehavior};

/// Retries arrive within seconds; a month leaves room to diagnose a late report.
const RETENTION_SECS: i64 = 30 * 24 * 60 * 60;

/// Removes expired receipts and their completed operations. Conflicted or pending
/// operations hold recovery state and are never expired.
pub(super) fn prune_expired(conn: &mut Connection) -> Result<(), MemoryProtocolError> {
    let cutoff = chrono::Utc::now().timestamp() - RETENTION_SECS;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    tx.execute(
        "DELETE FROM memory_operation_receipts WHERE completed_at < ?1",
        [cutoff],
    )
    .map_err(internal)?;
    tx.execute(
        "DELETE FROM memory_write_operations
         WHERE state='completed' AND updated_at < ?1
           AND operation_id NOT IN (SELECT operation_id FROM memory_operation_receipts)",
        [cutoff],
    )
    .map_err(internal)?;
    tx.commit().map_err(internal)
}
