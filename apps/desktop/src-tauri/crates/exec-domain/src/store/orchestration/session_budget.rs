//! How many Host sessions one person's machine can still attach.
//!
//! Core refuses a 33rd attached or starting session, whatever state the others are
//! in. The running and waiting counts the dispatcher already has say nothing about
//! idle or parked sessions, so this counts the sessions themselves.

use std::collections::HashSet;

use rusqlite::{params, Connection};

use crate::store::db_error;

/// Mirrors `MAX_ACTIVE_HARNESS_SESSIONS` in `packages/core/src/harness-host/outboundArbiter.ts`.
pub const HOST_SESSION_CAP: i64 = 32;

/// Admission estimate: known ready attachments (including idle and quarantined
/// ones) plus managed workers admitted but not attached yet consume this budget.
/// Core's atomic guard also counts in-flight user attachments not visible here;
/// its typed capacity refusal defers a worker safely if that race fills the Host.
///
/// A worker whose session is loaded is already in `loaded`, so it is counted once.
/// `None` means the Host is unknown, not empty: no room, so Host-bound work waits.
pub(super) fn host_session_room(
    connection: &Connection,
    user_id: &str,
    loaded: Option<&[String]>,
) -> Result<i64, String> {
    let Some(loaded) = loaded else { return Ok(0) };
    let held: HashSet<&str> = loaded.iter().map(String::as_str).collect();
    let mut statement = connection
        .prepare(
            "SELECT attempt.child_conversation_id
             FROM orchestration_worker_attempts AS attempt
             JOIN orchestration_workers AS worker
               ON worker.id = attempt.worker_id AND worker.current_generation = attempt.generation
             JOIN runs AS run ON run.id = worker.run_id
             WHERE run.user_id = ?1 AND attempt.state IN ('admitting', 'running')
               AND attempt.interface_mode = 'managed' AND worker.parent_worker_id IS NOT NULL
               AND (attempt.state='admitting' OR attempt.child_conversation_id IS NULL
                    OR worker.turn_phase IN ('running','settling'))",
        )
        .map_err(db_error)?;
    let reserved = statement
        .query_map(params![user_id], |row| row.get::<_, Option<String>>(0))
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?
        .into_iter()
        .filter(|conversation| conversation.as_deref().is_none_or(|id| !held.contains(id)))
        .count() as i64;
    Ok(HOST_SESSION_CAP - held.len() as i64 - reserved)
}
