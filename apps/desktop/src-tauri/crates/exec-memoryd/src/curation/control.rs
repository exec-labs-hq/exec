//! A person's decisions about one chat: process it now, or skip it. Each
//! returns the chat's new state, so a screen never has to guess the outcome.
use chrono::Utc;
use exec_memory_protocol::{ChatProcessing, MemoryProtocolError};
use rusqlite::{params, Connection};

use super::{chat_fingerprint, gates::CurationGates, holds, terminal};
use crate::processing;
use crate::queue::job::enqueue_curation_snapshot;
use crate::queue::lease::renew_lease;
use crate::queue::lifecycle::prune_curation_terminal_jobs;

const LEASE_SECS: i64 = 60;
const TERMINAL_JOBS_KEPT: usize = 100;

pub fn heartbeat(conn: &mut Connection, job_id: &str) -> Result<bool, MemoryProtocolError> {
    renew_lease(conn, job_id, "curation", LEASE_SECS)
}

/// Starts the chat now, ahead of the queue, when that would change anything.
/// A chat that is running, about to run, or protected from running is returned unchanged.
pub fn process_chat(
    conn: &mut Connection,
    gates: &CurationGates,
    trajectory_id: &str,
) -> Result<ChatProcessing, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let tx = conn.savepoint().map_err(internal)?;
    let before = status(&tx, trajectory_id, now)?;
    if !before.can_process {
        return Ok(before);
    }
    start(&tx, trajectory_id, now)?;
    let after = status(&tx, trajectory_id, now)?;
    tx.commit().map_err(internal)?;
    // The person asked for this now, so earlier dependency backoff no longer applies.
    gates.reset();
    Ok(after)
}

/// Stops work on the chat and keeps it from being picked up again until it has new messages.
pub fn skip_chat(
    conn: &mut Connection,
    trajectory_id: &str,
) -> Result<ChatProcessing, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    if status(conn, trajectory_id, now)?.can_skip {
        terminal::skip(conn, trajectory_id)?;
        prune_curation_terminal_jobs(conn, TERMINAL_JOBS_KEPT)?;
    }
    status(conn, trajectory_id, now)
}

/// Retries a failed or blocked search-index job. Chats are retried with `process_chat`.
pub fn retry_index_job(conn: &mut Connection, job_id: &str) -> Result<bool, MemoryProtocolError> {
    let changed = conn
        .execute(
            "UPDATE sync_queue SET status = 'queued', blocked_reason = NULL, diagnostic_code = NULL,
                    not_before = ?1, lease_owner = NULL, lease_expiry = NULL, report_token = NULL,
                    attempt_count = 0, updated_at = ?1
             WHERE id = ?2 AND work_kind = 'reindex' AND status IN ('blocked', 'failed')",
            params![Utc::now().timestamp(), job_id],
        )
        .map_err(internal)?;
    Ok(changed > 0)
}

fn status(
    conn: &Connection,
    trajectory_id: &str,
    now: i64,
) -> Result<ChatProcessing, MemoryProtocolError> {
    processing::for_ids(conn, &[trajectory_id.to_string()], now)?
        .into_iter()
        .next()
        .ok_or_else(|| MemoryProtocolError::NotFound("Chat not found".into()))
}

fn start(conn: &Connection, trajectory_id: &str, now: i64) -> Result<(), MemoryProtocolError> {
    holds::clear(conn, trajectory_id)?;
    let hurried = conn
        .execute(
            "UPDATE sync_queue SET status = 'queued', blocked_reason = NULL, not_before = ?2,
                    priority = ?3, updated_at = ?2
             WHERE work_kind = 'curate_trajectory' AND subject_id = ?1
               AND status IN ('queued', 'blocked')",
            params![trajectory_id, now, i64::MAX],
        )
        .map_err(internal)?;
    if hurried > 0 {
        return Ok(());
    }
    if !revive_failed_attempt(conn, trajectory_id, now)? {
        enqueue_curation_snapshot(conn, trajectory_id, i64::MAX)?;
    }
    Ok(())
}

/// Retrying the failed attempt for the same messages keeps the stages it already finished.
fn revive_failed_attempt(
    conn: &Connection,
    trajectory_id: &str,
    now: i64,
) -> Result<bool, MemoryProtocolError> {
    let current = chat_fingerprint::current(conn, trajectory_id)?;
    let revived = conn
        .execute(
            "UPDATE sync_queue SET status = 'queued', blocked_reason = NULL, diagnostic_code = NULL,
                    not_before = ?3, lease_owner = NULL, lease_expiry = NULL, report_token = NULL,
                    attempt_count = 0, priority = ?4, updated_at = ?3
             WHERE id = (SELECT id FROM sync_queue
                         WHERE work_kind = 'curate_trajectory' AND subject_id = ?1
                           AND status = 'failed' AND chat_fingerprint = ?2
                         ORDER BY updated_at DESC, rowid DESC LIMIT 1)",
            params![trajectory_id, current, now, i64::MAX],
        )
        .map_err(internal)?;
    Ok(revived > 0)
}

fn internal(error: rusqlite::Error) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
