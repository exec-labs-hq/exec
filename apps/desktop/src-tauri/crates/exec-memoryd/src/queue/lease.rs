//! Work queue leasing, renewal, and expiration reclamation.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};

use super::job::QueueJobRecord;
use exec_memory_protocol::errors::MemoryProtocolError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueueLane {
    Sync,
    Curation,
}

pub fn lease_next_job(
    conn: &mut Connection,
    worker_id: &str,
    lease_secs: i64,
    lane: QueueLane,
) -> Result<Option<QueueJobRecord>, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let (work_filter, status_filter) = match lane {
        QueueLane::Sync => (
            "work_kind IN ('reconcile_source', 'reindex')",
            "status IN ('queued', 'retry_wait')",
        ),
        QueueLane::Curation => (
            "work_kind = 'curate_trajectory'",
            "status IN ('queued', 'blocked')",
        ),
    };
    let query = format!(
        "SELECT id, work_kind, source_id, reason, priority, status, attempt_count,
                max_attempts, not_before, lease_owner, lease_expiry, completed_units,
                total_units, diagnostic_code, payload_ref, created_at, updated_at
         FROM sync_queue
         WHERE {work_filter} AND {status_filter} AND not_before <= ?1
         ORDER BY priority DESC, created_at ASC LIMIT 1"
    );
    let job_opt: Option<QueueJobRecord> = conn
        .query_row(&query, params![now], |r| {
            Ok(QueueJobRecord {
                id: r.get(0)?,
                work_kind: r.get(1)?,
                source_id: r.get(2)?,
                reason: r.get(3)?,
                priority: r.get(4)?,
                status: r.get(5)?,
                attempt_count: r.get(6)?,
                max_attempts: r.get(7)?,
                not_before: r.get(8)?,
                lease_owner: r.get(9)?,
                lease_expiry: r.get(10)?,
                completed_units: r.get(11)?,
                total_units: r.get(12)?,
                diagnostic_code: r.get(13)?,
                payload_ref: r.get(14)?,
                created_at: r.get(15)?,
                updated_at: r.get(16)?,
            })
        })
        .optional()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    if let Some(mut job) = job_opt {
        let expiry = now + lease_secs;
        conn.execute(
            // A job leaving `blocked` no longer has that reason; keeping it
            // would mislabel whatever happens on this attempt.
            "UPDATE sync_queue SET status = 'leased', blocked_reason = NULL, lease_owner = ?1,
                    lease_expiry = ?2, updated_at = ?3 WHERE id = ?4",
            params![worker_id, expiry, now, job.id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        job.status = "leased".to_string();
        job.lease_owner = Some(worker_id.to_string());
        job.lease_expiry = Some(expiry);
        job.updated_at = now;
        Ok(Some(job))
    } else {
        Ok(None)
    }
}

pub fn renew_lease(
    conn: &mut Connection,
    job_id: &str,
    worker_id: &str,
    lease_secs: i64,
) -> Result<bool, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let expiry = now + lease_secs;
    let rows = conn
        .execute(
            "UPDATE sync_queue SET lease_expiry = ?1, updated_at = ?2
             WHERE id = ?3 AND lease_owner = ?4 AND status IN ('leased', 'running')",
            params![expiry, now, job_id, worker_id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok(rows > 0)
}

pub fn reclaim_expired_leases(conn: &mut Connection) -> Result<usize, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let rows = conn
        .execute(
            "UPDATE sync_queue SET status = 'queued', lease_owner = NULL, lease_expiry = NULL, updated_at = ?1
             WHERE status IN ('leased', 'running') AND lease_expiry <= ?1",
            params![now],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok(rows)
}
