//! Durable stage hand-off for curation jobs.

use chrono::Utc;
use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use crate::queue::lifecycle::complete_job;

#[derive(Debug, Clone)]
pub struct Checkpoint {
    pub stage: String,
    pub data: Value,
}

pub fn load(conn: &Connection, job_id: &str) -> Result<Option<Checkpoint>, MemoryProtocolError> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT stage, data_json FROM curation_checkpoints WHERE job_id = ?1",
            [job_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(internal)?;
    row.map(|(stage, data)| {
        serde_json::from_str(&data)
            .map(|data| Checkpoint { stage, data })
            .map_err(internal)
    })
    .transpose()
}

pub fn save(
    conn: &Connection,
    job_id: &str,
    fingerprint: &str,
    stage: &str,
    data: &Value,
) -> Result<(), MemoryProtocolError> {
    conn.execute(
        "INSERT INTO curation_checkpoints(job_id, chat_fingerprint, stage, data_json, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(job_id) DO UPDATE SET chat_fingerprint = excluded.chat_fingerprint,
           stage = excluded.stage, data_json = excluded.data_json, updated_at = excluded.updated_at",
        params![job_id, fingerprint, stage, data.to_string(), Utc::now().timestamp()],
    )
    .map_err(internal)?;
    Ok(())
}

pub fn requeue(
    conn: &Connection,
    job_id: &str,
    stage: &str,
    result: &Value,
) -> Result<(), MemoryProtocolError> {
    let now = Utc::now().timestamp();
    conn.execute(
        "UPDATE sync_queue SET status = 'queued', stage = ?1, result_json = ?2,
                lease_owner = NULL, lease_expiry = NULL, updated_at = ?3
         WHERE id = ?4 AND status IN ('leased', 'running')",
        params![stage, result.to_string(), now, job_id],
    )
    .map_err(internal)?;
    Ok(())
}

pub fn clear(conn: &Connection, job_id: &str) -> Result<(), MemoryProtocolError> {
    conn.execute(
        "DELETE FROM curation_checkpoints WHERE job_id = ?1",
        [job_id],
    )
    .map_err(internal)?;
    Ok(())
}

pub fn finish_terminal(
    conn: &mut Connection,
    job_id: &str,
    result: Value,
    now: i64,
) -> Result<(), MemoryProtocolError> {
    let tx = conn.savepoint().map_err(internal)?;
    let (trajectory_id, fingerprint) = subject_and_fingerprint(&tx, job_id)?;
    let event_count: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM trajectory_events WHERE trajectory_id = ?1 AND is_active = 1",
            [&trajectory_id],
            |row| row.get(0),
        )
        .map_err(internal)?;
    tx.execute(
        "UPDATE trajectories SET judged_fingerprint = NULLIF(?1, ''), judged_event_count = ?2,
                judged_at = ?3, judgement_json = ?4 WHERE id = ?5",
        params![
            fingerprint,
            event_count,
            now,
            result.to_string(),
            trajectory_id
        ],
    )
    .map_err(internal)?;
    tx.execute(
        "UPDATE sync_queue SET stage = 'l5', result_json = ?1 WHERE id = ?2",
        params![result.to_string(), job_id],
    )
    .map_err(internal)?;
    clear(&tx, job_id)?;
    complete_job(&tx, job_id)?;
    tx.commit().map_err(internal)
}

pub fn subject_and_fingerprint(
    conn: &Connection,
    job_id: &str,
) -> Result<(String, String), MemoryProtocolError> {
    conn.query_row(
        "SELECT subject_id, COALESCE(chat_fingerprint, '') FROM sync_queue WHERE id = ?1",
        [job_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .map_err(internal)
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
