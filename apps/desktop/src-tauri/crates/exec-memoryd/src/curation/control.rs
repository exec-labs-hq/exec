//! Human-triggered curation job controls and lease renewal.

use chrono::Utc;
use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::{params, Connection};

use crate::queue::lease::renew_lease;

use super::gates::CurationGates;

const LEASE_SECS: i64 = 60;

pub fn heartbeat(conn: &mut Connection, job_id: &str) -> Result<bool, MemoryProtocolError> {
    renew_lease(conn, job_id, "curation", LEASE_SECS)
}

pub fn retry_processing(
    conn: &mut Connection,
    gates: &CurationGates,
    job_id: Option<&str>,
) -> Result<usize, MemoryProtocolError> {
    gates.reset();
    let now = Utc::now().timestamp();
    let changed = match job_id {
        Some(id) => conn.execute(
            "UPDATE sync_queue SET status = 'queued', blocked_reason = NULL, not_before = ?1,
                    lease_owner = NULL, lease_expiry = NULL, updated_at = ?1
             WHERE id = ?2 AND work_kind = 'curate_trajectory' AND status IN ('blocked', 'failed')",
            params![now, id],
        ),
        None => conn.execute(
            "UPDATE sync_queue SET status = 'queued', blocked_reason = NULL, not_before = ?1,
                    lease_owner = NULL, lease_expiry = NULL, updated_at = ?1
             WHERE work_kind = 'curate_trajectory' AND status IN ('blocked', 'failed')",
            params![now],
        ),
    }
    .map_err(internal)?;
    Ok(changed)
}

pub fn dismiss_job(conn: &mut Connection, job_id: &str) -> Result<bool, MemoryProtocolError> {
    let changed = conn
        .execute(
            "UPDATE sync_queue SET status = 'cancelled', updated_at = ?1
             WHERE id = ?2 AND work_kind = 'curate_trajectory' AND status IN ('blocked', 'failed')",
            params![Utc::now().timestamp(), job_id],
        )
        .map_err(internal)?;
    Ok(changed > 0)
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
