//! Work queue job lifecycle transitions, completion, retry policy, cancellation, and retention.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};

use exec_memory_protocol::errors::MemoryProtocolError;

pub fn mark_running(conn: &mut Connection, job_id: &str) -> Result<(), MemoryProtocolError> {
    let now = Utc::now().timestamp();
    conn.execute(
        "UPDATE sync_queue SET status = 'running', updated_at = ?1 WHERE id = ?2 AND status = 'leased'",
        params![now, job_id],
    )
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok(())
}

pub fn update_progress(
    conn: &mut Connection,
    job_id: &str,
    completed: usize,
    total: Option<usize>,
) -> Result<(), MemoryProtocolError> {
    let now = Utc::now().timestamp();
    conn.execute(
        "UPDATE sync_queue SET completed_units = ?1, total_units = ?2, updated_at = ?3 WHERE id = ?4",
        params![completed as i64, total.map(|t| t as i64), now, job_id],
    )
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok(())
}

pub fn complete_job(conn: &Connection, job_id: &str) -> Result<(), MemoryProtocolError> {
    let now = Utc::now().timestamp();
    // Retention follows the job's lane, not whether it happens to have a source.
    let job: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT work_kind, source_id FROM sync_queue WHERE id = ?1",
            params![job_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    // Conditionally complete only if currently running or leased (never overwrite cancelled)
    conn.execute(
        "UPDATE sync_queue SET status = 'complete', updated_at = ?1 WHERE id = ?2 AND status IN ('running', 'leased')",
        params![now, job_id],
    )
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    if let Some((kind, source_id)) = job {
        if kind == "curate_trajectory" {
            prune_curation_terminal_jobs(conn, 100)?;
        } else {
            prune_terminal_jobs(conn, source_id.as_deref(), 1)?;
        }
    }

    Ok(())
}

pub fn fail_or_retry_job(
    conn: &mut Connection,
    job_id: &str,
    err_code: &str,
) -> Result<bool, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let row_opt: Option<(i64, i64, Option<String>, String)> = conn
        .query_row(
            "SELECT attempt_count, max_attempts, source_id, status FROM sync_queue WHERE id = ?1",
            params![job_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    let Some((attempts, max_attempts, source_id, current_status)) = row_opt else {
        return Ok(false);
    };

    // If already cancelled, do not transition to retry or failed
    if current_status == "cancelled" {
        return Ok(false);
    }

    let next_attempt = attempts + 1;
    if next_attempt < max_attempts {
        let backoff_secs = (2_i64.pow(next_attempt as u32)).min(60);
        let not_before = now + backoff_secs;
        conn.execute(
            "UPDATE sync_queue SET status = 'retry_wait', attempt_count = ?1, not_before = ?2,
                    diagnostic_code = ?3, updated_at = ?4 WHERE id = ?5 AND status IN ('running', 'leased')",
            params![next_attempt, not_before, err_code, now, job_id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        Ok(true)
    } else {
        conn.execute(
            "UPDATE sync_queue SET status = 'failed', attempt_count = ?1,
                    diagnostic_code = ?2, updated_at = ?3 WHERE id = ?4 AND status IN ('running', 'leased')",
            params![next_attempt, err_code, now, job_id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        if let Some(ref sid) = source_id {
            let _ = mark_source_degraded(conn, sid, err_code);
        }

        // Prune older terminal records for this source
        let _ = prune_terminal_jobs(conn, source_id.as_deref(), 1);
        Ok(false)
    }
}

pub fn set_blocked(
    conn: &mut Connection,
    job_id: &str,
    reason: &str,
    not_before: i64,
) -> Result<(), MemoryProtocolError> {
    let now = Utc::now().timestamp();
    conn.execute(
        "UPDATE sync_queue SET status = 'blocked', blocked_reason = ?1, not_before = ?2,
                lease_owner = NULL, lease_expiry = NULL, updated_at = ?3
         WHERE id = ?4 AND status IN ('leased', 'running')",
        params![reason, not_before, now, job_id],
    )
    .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    Ok(())
}

/// Requeue malformed curation output without allowing a persistent bad chat to spin.
/// Returns whether the attempt was queued again; an exhausted one fails and is
/// held so the background scan leaves the chat alone.
pub fn fail_or_requeue(
    conn: &mut Connection,
    job_id: &str,
    error: &str,
) -> Result<bool, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let row: Option<(i64, i64)> = conn
        .query_row(
            "SELECT attempt_count, max_attempts FROM sync_queue WHERE id = ?1",
            params![job_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|cause| MemoryProtocolError::Internal(cause.to_string()))?;
    let Some((attempts, maximum)) = row else {
        return Ok(false);
    };
    let next_attempt = attempts + 1;
    if next_attempt >= maximum {
        crate::curation::terminal::fail(conn, job_id, error, Some(next_attempt))?;
        return Ok(false);
    }
    let changed = conn
        .execute(
            "UPDATE sync_queue SET status = 'queued', attempt_count = ?1, not_before = ?2,
                    diagnostic_code = ?3, last_error_at = ?4, lease_owner = NULL,
                    lease_expiry = NULL, updated_at = ?4
             WHERE id = ?5 AND status IN ('leased', 'running')",
            params![next_attempt, now + 60, error, now, job_id],
        )
        .map_err(|cause| MemoryProtocolError::Internal(cause.to_string()))?;
    Ok(changed > 0)
}

pub fn mark_source_degraded(
    conn: &mut Connection,
    source_id: &str,
    diagnostic_code: &str,
) -> Result<(), MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let existing_coverage: Option<String> = conn
        .query_row(
            "SELECT coverage FROM source_status WHERE source_id = ?1",
            params![source_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    let coverage = existing_coverage.unwrap_or_else(|| "unavailable".to_string());

    let diag = if diagnostic_code.contains("Unsupported schema")
        || diagnostic_code.contains("unsupported_schema")
    {
        "unsupported_schema"
    } else if diagnostic_code.contains("Corrupt") {
        "corrupt_record"
    } else {
        diagnostic_code
    };

    conn.execute(
        "INSERT INTO source_status (source_id, status, last_attempt_at, coverage, diagnostic_code, last_checked_at)
         VALUES (?1, 'degraded', ?2, ?3, ?4, ?2)
         ON CONFLICT(source_id) DO UPDATE SET
            status = 'degraded',
            last_attempt_at = excluded.last_attempt_at,
            coverage = source_status.coverage,
            diagnostic_code = excluded.diagnostic_code,
            last_checked_at = excluded.last_checked_at",
        params![source_id, now, coverage, diag],
    )
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok(())
}

pub fn cancel_jobs(
    conn: &mut Connection,
    source_id: Option<&str>,
) -> Result<usize, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let rows = match source_id {
        Some(sid) => conn.execute(
            "UPDATE sync_queue SET status = 'cancelled', updated_at = ?1
             WHERE source_id = ?2 AND status IN ('queued', 'leased', 'running', 'retry_wait', 'blocked')",
            params![now, sid],
        ),
        None => conn.execute(
            "UPDATE sync_queue SET status = 'cancelled', updated_at = ?1
             WHERE work_kind IN ('reconcile_source', 'reindex')
               AND status IN ('queued', 'leased', 'running', 'retry_wait')",
            params![now],
        ),
    }
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    let _ = prune_terminal_jobs(conn, source_id, 1);
    Ok(rows)
}

pub fn prune_curation_terminal_jobs(
    conn: &Connection,
    retain_count: usize,
) -> Result<usize, MemoryProtocolError> {
    let deleted = conn
        .execute(
            "DELETE FROM sync_queue
             WHERE work_kind = 'curate_trajectory'
               AND status IN ('complete', 'completed', 'failed', 'cancelled')
               AND id NOT IN (
                   SELECT id FROM sync_queue
                   WHERE work_kind = 'curate_trajectory'
                     AND status IN ('complete', 'completed', 'failed', 'cancelled')
                   ORDER BY updated_at DESC, id DESC LIMIT ?1
               )",
            params![retain_count as i64],
        )
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    Ok(deleted)
}

/// Prunes older terminal jobs (complete, failed, cancelled), bounding queue record accumulation.
pub fn prune_terminal_jobs(
    conn: &Connection,
    source_id: Option<&str>,
    retain_count: usize,
) -> Result<usize, MemoryProtocolError> {
    let deleted = match source_id {
        Some(sid) => conn.execute(
            "DELETE FROM sync_queue
             WHERE source_id = ?1
               AND status IN ('complete', 'failed', 'cancelled')
               AND id NOT IN (
                   SELECT id FROM sync_queue
                   WHERE source_id = ?1 AND status IN ('complete', 'failed', 'cancelled')
                   ORDER BY updated_at DESC LIMIT ?2
               )",
            params![sid, retain_count as i64],
        ),
        None => conn.execute(
            "DELETE FROM sync_queue
             WHERE work_kind IN ('reconcile_source', 'reindex')
               AND status IN ('complete', 'failed', 'cancelled')
               AND id NOT IN (
                   SELECT id FROM sync_queue
                   WHERE work_kind IN ('reconcile_source', 'reindex')
                     AND status IN ('complete', 'failed', 'cancelled')
                   ORDER BY updated_at DESC LIMIT ?1
               )",
            params![retain_count as i64],
        ),
    }
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok(deleted)
}
