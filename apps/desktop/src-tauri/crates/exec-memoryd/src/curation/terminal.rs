//! The only places a curation attempt ends without a result. Each one records
//! the matching hold in the same savepoint, so a failure or Skip cannot be
//! forgotten and the background scan cannot spend credits on it again.
use chrono::Utc;
use exec_memory_protocol::MemoryProtocolError;
use rusqlite::{params, Connection};

use super::{chat_fingerprint, checkpoint, holds, holds::HoldKind};

pub const INVALID_STAGE: &str = "invalid_curation_stage";

/// Fails a leased or running attempt. Returns whether this call ended it.
/// `attempts` replaces the attempt count when the caller tracks one.
pub fn fail(
    conn: &mut Connection,
    job_id: &str,
    code: &str,
    attempts: Option<i64>,
) -> Result<bool, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let tx = conn.savepoint().map_err(internal)?;
    let changed = tx
        .execute(
            "UPDATE sync_queue SET status = 'failed', diagnostic_code = ?2, last_error_at = ?3,
                    attempt_count = COALESCE(?4, attempt_count), lease_owner = NULL,
                    lease_expiry = NULL, report_token = NULL, updated_at = ?3
             WHERE id = ?1 AND status IN ('leased', 'running')",
            params![job_id, code, now, attempts],
        )
        .map_err(internal)?;
    if changed > 0 {
        hold_current_chat(&tx, job_id, code)?;
    }
    tx.commit().map_err(internal)?;
    Ok(changed > 0)
}

pub fn fail_invalid_stage(conn: &mut Connection, job_id: &str) -> Result<(), MemoryProtocolError> {
    fail(conn, job_id, INVALID_STAGE, None).map(|_| ())
}

/// A person's Skip. Every unfinished or failed attempt for the chat ends, and
/// clearing their leases and tokens fences any result that arrives late.
pub fn skip(conn: &mut Connection, trajectory_id: &str) -> Result<(), MemoryProtocolError> {
    let tx = conn.savepoint().map_err(internal)?;
    tx.execute(
        "DELETE FROM curation_checkpoints WHERE job_id IN (
            SELECT id FROM sync_queue WHERE work_kind = 'curate_trajectory' AND subject_id = ?1)",
        [trajectory_id],
    )
    .map_err(internal)?;
    tx.execute(
        "UPDATE sync_queue SET status = 'cancelled', lease_owner = NULL, lease_expiry = NULL,
                report_token = NULL, updated_at = ?2
         WHERE work_kind = 'curate_trajectory' AND subject_id = ?1
           AND status IN ('queued', 'leased', 'running', 'blocked', 'failed')",
        params![trajectory_id, Utc::now().timestamp()],
    )
    .map_err(internal)?;
    holds::set(&tx, trajectory_id, HoldKind::Skipped, None)?;
    tx.commit().map_err(internal)
}

/// Holds the chat only if it still has the messages the attempt was built from.
/// Newer messages are a new chat to process and must stay eligible.
fn hold_current_chat(
    conn: &Connection,
    job_id: &str,
    code: &str,
) -> Result<(), MemoryProtocolError> {
    let (trajectory_id, attempted) = checkpoint::subject_and_fingerprint(conn, job_id)?;
    if chat_fingerprint::current(conn, &trajectory_id)? == attempted {
        holds::set(conn, &trajectory_id, HoldKind::Failed, Some(code))?;
    }
    Ok(())
}

fn internal(error: rusqlite::Error) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
