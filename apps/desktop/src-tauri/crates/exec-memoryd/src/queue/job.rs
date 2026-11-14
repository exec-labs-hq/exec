//! Job definition, enqueueing, and coalescing for the sync queue.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

use exec_memory_protocol::errors::MemoryProtocolError;

#[derive(Debug, Clone)]
pub struct QueueJobRecord {
    pub id: String,
    pub work_kind: String,
    pub source_id: Option<String>,
    pub reason: String,
    pub priority: i64,
    pub status: String,
    pub attempt_count: i64,
    pub max_attempts: i64,
    pub not_before: i64,
    pub lease_owner: Option<String>,
    pub lease_expiry: Option<i64>,
    pub completed_units: Option<i64>,
    pub total_units: Option<i64>,
    pub diagnostic_code: Option<String>,
    pub payload_ref: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

pub fn enqueue_reconcile(
    conn: &mut Connection,
    source_id: &str,
    reason: &str,
    priority: i64,
) -> Result<String, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let existing: Option<(String, i64)> = conn
        .query_row(
            "SELECT id, priority FROM sync_queue
             WHERE source_id = ?1 AND work_kind = 'reconcile_source'
               AND status IN ('queued', 'leased', 'running', 'retry_wait')",
            params![source_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    if let Some((id, curr_pri)) = existing {
        let new_pri = curr_pri.max(priority);
        conn.execute(
            "UPDATE sync_queue SET reason = ?1, priority = ?2, updated_at = ?3 WHERE id = ?4",
            params![reason, new_pri, now, id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        Ok(id)
    } else {
        let id = format!("job_{}", Uuid::new_v4());
        conn.execute(
            "INSERT INTO sync_queue (
                id, work_kind, source_id, reason, priority, status,
                attempt_count, max_attempts, not_before, created_at, updated_at
             ) VALUES (?1, 'reconcile_source', ?2, ?3, ?4, 'queued', 0, 3, 0, ?5, ?5)",
            params![id, source_id, reason, priority, now],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        Ok(id)
    }
}

/// Enqueue one active curation job per trajectory, retaining the highest signal score.
pub fn enqueue_curation(
    conn: &mut Connection,
    trajectory_id: &str,
    priority: i64,
) -> Result<String, MemoryProtocolError> {
    let tx = conn
        .savepoint()
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    let id = enqueue_curation_snapshot(&tx, trajectory_id, priority)?;
    tx.commit()
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    Ok(id)
}

pub(crate) fn enqueue_curation_snapshot(
    conn: &Connection,
    trajectory_id: &str,
    priority: i64,
) -> Result<String, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    // Callers clear a hold they are entitled to clear before queueing the chat.
    if crate::curation::holds::is_held(conn, trajectory_id)? {
        return Err(MemoryProtocolError::InvalidRequest(
            "This chat was skipped or could not be checked. Try again from Memory.".into(),
        ));
    }
    let fingerprint = crate::curation::chat_fingerprint::current(conn, trajectory_id)?;
    let existing: Option<(String, i64)> = conn
        .query_row(
            "SELECT id, priority FROM sync_queue
             WHERE subject_id = ?1 AND work_kind = 'curate_trajectory'
               AND status IN ('queued', 'leased', 'running', 'blocked')",
            params![trajectory_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;

    if let Some((id, current_priority)) = existing {
        conn.execute(
            "UPDATE sync_queue SET priority = ?1, updated_at = ?2 WHERE id = ?3",
            params![current_priority.max(priority), now, id],
        )
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
        return Ok(id);
    }

    let id = format!("job_{}", Uuid::new_v4());
    conn.execute(
        "INSERT INTO sync_queue (
            id, work_kind, subject_id, reason, priority, status,
            attempt_count, max_attempts, not_before, created_at, updated_at, chat_fingerprint
         ) VALUES (?1, 'curate_trajectory', ?2, 'background_curation', ?3, 'queued', 0, 3, 0, ?4, ?4, ?5)",
        params![id, trajectory_id, priority, now, fingerprint],
    )
    .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    Ok(id)
}

pub fn enqueue_all_sources(
    conn: &mut Connection,
    reason: &str,
    priority: i64,
) -> Result<usize, MemoryProtocolError> {
    let sources: Vec<(String, String)> = {
        let mut stmt = conn
            .prepare("SELECT id, harness_id FROM sources WHERE enabled = 1")
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        rows.filter_map(Result::ok).collect()
    };

    let mut count = 0;
    for (id, harness_id) in sources {
        if exec_agent_sources::adapter_for(&harness_id).is_none() {
            retire_adapterless_source(conn, &id)?;
            continue;
        }
        enqueue_reconcile(conn, &id, reason, priority)?;
        count += 1;
    }
    Ok(count)
}

/// Stops syncing a source whose adapter no longer exists (a retired agent).
/// Only the enabled flag changes; chats it already imported stay readable.
pub fn retire_adapterless_source(
    conn: &Connection,
    source_id: &str,
) -> Result<(), MemoryProtocolError> {
    conn.execute(
        "UPDATE sources SET enabled = 0, updated_at = ?1 WHERE id = ?2",
        params![Utc::now().timestamp(), source_id],
    )
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok(())
}
