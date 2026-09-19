use rusqlite::{Connection, OptionalExtension, params};

use super::super::db_error;
use super::types::{AdmitWorker, InterfaceMode};

/// Active workers for one person across every run on this machine.
///
/// Backs the machine safety ceiling only. Product capacity is decided per
/// run by [`count_active_workers_in_run`].
pub fn count_active_workers(connection: &Connection, user_id: &str) -> Result<i64, String> {
    connection
        .query_row(
            "SELECT COUNT(*)
             FROM orchestration_worker_attempts AS attempt
             JOIN orchestration_workers AS worker ON worker.id = attempt.worker_id
             JOIN orchestration_runs AS run ON run.id = worker.run_id
             LEFT JOIN conversations AS conversation
               ON conversation.id = attempt.child_conversation_id AND conversation.deleted_at IS NULL
             WHERE run.user_id = ?1
               AND attempt.state IN ('admitting', 'running')
               AND (attempt.child_conversation_id IS NULL OR conversation.state = 'working')",
            params![user_id],
            |row| row.get(0),
        )
        .map_err(db_error)
}

/// Active workers inside one run, identified by its thread.
///
/// A run is scoped to a thread and its worktree, which is also the scope the
/// write lease uses. Counting here means one long migration cannot starve the
/// interactive chats in other threads, and vice versa.
pub fn count_active_workers_in_run(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
) -> Result<i64, String> {
    connection
        .query_row(
            "SELECT COUNT(*)
             FROM orchestration_worker_attempts AS attempt
             JOIN orchestration_workers AS worker ON worker.id = attempt.worker_id
             JOIN orchestration_runs AS run ON run.id = worker.run_id
             LEFT JOIN conversations AS conversation
               ON conversation.id = attempt.child_conversation_id AND conversation.deleted_at IS NULL
             WHERE run.user_id = ?1
               AND run.thread_id = ?2
               AND attempt.state IN ('admitting', 'running')
               AND (attempt.child_conversation_id IS NULL OR conversation.state = 'working')",
            params![user_id, thread_id],
            |row| row.get(0),
        )
        .map_err(db_error)
}

/// Active file-changing workers inside one run.
///
/// Scoped to the run because the worktree they contend for is scoped to the
/// run. A writer in another thread touches a different checkout and is not a
/// conflict.
pub fn count_active_mutation_workers(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
) -> Result<i64, String> {
    connection
        .query_row(
            "SELECT COUNT(*)
             FROM orchestration_worker_attempts AS attempt
             JOIN orchestration_workers AS worker ON worker.id = attempt.worker_id
             JOIN orchestration_runs AS run ON run.id = worker.run_id
             LEFT JOIN conversations AS conversation
               ON conversation.id = attempt.child_conversation_id AND conversation.deleted_at IS NULL
             WHERE run.user_id = ?1
               AND run.thread_id = ?2
               AND worker.mutation_capability = 'mutating'
               AND attempt.state IN ('admitting', 'running')
               AND (attempt.child_conversation_id IS NULL OR conversation.state = 'working')",
            params![user_id, thread_id],
            |row| row.get(0),
        )
        .map_err(db_error)
}

pub fn lease_held(connection: &Connection, thread_id: &str) -> Result<bool, String> {
    let held: Option<i64> = connection
        .query_row(
            "SELECT 1 FROM worktree_write_leases WHERE thread_id = ?1",
            params![thread_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    Ok(held.is_some())
}

pub fn worker_has_live_attempt(connection: &Connection, worker_id: &str) -> Result<bool, String> {
    let live: Option<i64> = connection
        .query_row(
            "SELECT 1 FROM orchestration_worker_attempts
             WHERE worker_id = ?1 AND state IN ('admitting', 'running')",
            params![worker_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    Ok(live.is_some())
}

pub fn plan_decided(connection: &Connection, run_id: &str) -> Result<bool, String> {
    let decided: Option<i64> = connection
        .query_row(
            "SELECT 1 FROM orchestration_plan_decisions WHERE run_id = ?1",
            params![run_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    Ok(decided.is_some())
}

pub fn ensure_active_run(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
    parent_conversation_id: &str,
    now_ms: i64,
) -> Result<String, String> {
    let existing: Option<String> = connection
        .query_row(
            "SELECT id FROM orchestration_runs
             WHERE parent_conversation_id = ?1 AND user_id = ?2 AND state = 'active'",
            params![parent_conversation_id, user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    if let Some(id) = existing {
        connection
            .execute(
                "UPDATE orchestration_runs SET updated_at_ms = ?2 WHERE id = ?1",
                params![id, now_ms],
            )
            .map_err(db_error)?;
        return Ok(id);
    }
    let id = format!("run_{}", uuid::Uuid::new_v4());
    connection
        .execute(
            "INSERT INTO orchestration_runs(
               id, user_id, thread_id, parent_conversation_id, state,
               acknowledged_at_ms, created_at_ms, updated_at_ms
             ) VALUES(?1, ?2, ?3, ?4, 'active', NULL, ?5, ?5)",
            params![id, user_id, thread_id, parent_conversation_id, now_ms],
        )
        .map_err(db_error)?;
    Ok(id)
}

pub fn insert_attempt(
    connection: &Connection,
    worker_id: &str,
    generation: i64,
    request: &AdmitWorker<'_>,
) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO orchestration_worker_attempts(
               worker_id, generation, candidate_position, interface_mode,
               harness_id, model_id, model_effort, state, may_have_mutated
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, 'admitting', 0)",
            params![
                worker_id,
                generation,
                request.candidate_position,
                request.interface_mode.as_str(),
                request.harness_id,
                request.model_id,
                request.model_effort,
            ],
        )
        .map_err(db_error)?;
    Ok(())
}

pub fn record_observation(
    connection: &Connection,
    worker_id: &str,
    generation: i64,
    now_ms: i64,
    phase: &str,
    activity_text: Option<&str>,
    reason_code: Option<&str>,
) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO orchestration_worker_observations(
               worker_id, generation, sequence, observed_at_ms, phase,
               activity_text, reason_code
             )
             SELECT ?1, ?2,
                    COALESCE(MAX(sequence), 0) + 1, ?3, ?4, ?5, ?6
             FROM orchestration_worker_observations
             WHERE worker_id = ?1 AND generation = ?2",
            params![
                worker_id,
                generation,
                now_ms,
                phase,
                activity_text,
                reason_code
            ],
        )
        .map_err(db_error)?;
    Ok(())
}

/// Take the one write lease for a worktree, on a fence that only ever rises.
pub fn acquire_lease(
    connection: &Connection,
    thread_id: &str,
    worker_id: &str,
    generation: i64,
    kind: InterfaceMode,
    now_ms: i64,
) -> Result<i64, String> {
    connection
        .execute(
            "INSERT INTO worktree_write_lease_fences(thread_id, next_fence)
             VALUES(?1, 1)
             ON CONFLICT(thread_id) DO UPDATE SET next_fence = next_fence + 1",
            params![thread_id],
        )
        .map_err(db_error)?;
    let fence: i64 = connection
        .query_row(
            "SELECT next_fence FROM worktree_write_lease_fences WHERE thread_id = ?1",
            params![thread_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    connection
        .execute(
            "INSERT INTO worktree_write_leases(
               thread_id, holder_worker_id, holder_generation, holder_kind, fence, acquired_at_ms
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                thread_id,
                worker_id,
                generation,
                kind.as_str(),
                fence,
                now_ms
            ],
        )
        .map_err(db_error)?;
    Ok(fence)
}
