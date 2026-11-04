//! Scope the unknown-mutation recovery rule to native-owned personal work.
use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};

use crate::orchestration::delegation_policy::MAX_ATTEMPT_RETRIES;
use crate::store::db_error;

pub(super) type InitialEndings = HashMap<String, &'static str>;

/// A retry changes the current attempt and retry count. Predict terminal
/// ancestors from the original boot snapshot, before any recovery is applied.
pub(super) fn initial_endings(attempts: &[super::Lost]) -> InitialEndings {
    attempts
        .iter()
        .filter(|lost| !lost.settling)
        .filter_map(|lost| {
            let reason = if lost.may_have_mutated {
                "app_restart"
            } else if lost.retry_count >= MAX_ATTEMPT_RETRIES {
                "retries_exhausted"
            } else {
                return None;
            };
            Some((lost.worker_id.clone(), reason))
        })
        .collect()
}

pub(super) fn owns_worker(connection: &Connection, worker_id: &str) -> Result<bool, String> {
    connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM orchestration_workers AS worker
         JOIN runs AS run ON run.id=worker.run_id
         JOIN conversations AS root ON root.id=run.parent_conversation_id AND root.user_id=run.user_id
         JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
         WHERE worker.id=?1 AND worker.parent_worker_id IS NOT NULL
           AND root.thread_id=thread.id AND root.purpose='personal'
           AND thread.kind='task' AND thread.repository_id IS NULL AND thread.branch=''
           AND thread.loop_id IS NULL AND run.repository_id IS NULL)",
        [worker_id], |row|row.get(0),
    ).map_err(db_error)
}

/// Snapshot order follows a wall clock, so an uncertain ancestor can still be
/// awaiting its own recovery. Inspect native ancestry before a new generation.
pub(super) fn stop_reason(
    connection: &Connection,
    worker_id: &str,
    generation: i64,
    initial_endings: &InitialEndings,
) -> Result<Option<String>, String> {
    let pending:Option<String>=connection.query_row(
        "SELECT COALESCE(origin.failure_code,
           CASE WHEN operation.cause='user_stopped' THEN 'user_stopped' ELSE 'parent_closed' END)
         FROM orchestration_stop_operation_targets target
         JOIN orchestration_stop_operations operation ON operation.operation_id=target.operation_id
         JOIN orchestration_workers worker ON worker.id=target.worker_id AND worker.run_id=operation.run_id
         LEFT JOIN orchestration_worker_attempts origin ON origin.worker_id=operation.target_worker_id
           AND origin.generation=operation.target_generation
         WHERE target.worker_id=?1 AND target.generation=?2 AND operation.state='pending'
         ORDER BY operation.created_at_ms,operation.operation_id LIMIT 1",
        params![worker_id,generation],|row|row.get(0),
    ).optional().map_err(db_error)?;
    if pending.is_some() {
        return Ok(pending);
    }
    // UNION makes even a corrupt parent cycle finite. Parent links, rather than
    // an agent-supplied address prefix, establish native ancestry within the Run.
    let mut ancestors = connection
        .prepare(
            "WITH RECURSIVE ancestors AS (
           SELECT id,run_id,parent_worker_id,children_closed_at_ms,path,current_generation
           FROM orchestration_workers WHERE id=?1
           UNION
           SELECT parent.id,parent.run_id,parent.parent_worker_id,parent.children_closed_at_ms,
             parent.path,parent.current_generation
           FROM orchestration_workers parent JOIN ancestors child
             ON parent.id=child.parent_worker_id AND parent.run_id=child.run_id)
         SELECT ancestors.id,ancestors.children_closed_at_ms IS NOT NULL,
           COALESCE(attempt.failure_code,'parent_closed')
         FROM ancestors
         LEFT JOIN orchestration_worker_attempts attempt ON attempt.worker_id=ancestors.id
           AND attempt.generation=ancestors.current_generation
         WHERE ancestors.id<>?1 ORDER BY length(ancestors.path) DESC",
        )
        .map_err(db_error)?;
    let rows = ancestors
        .query_map([worker_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, bool>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(db_error)?;
    for row in rows {
        let (id, closed, reason) = row.map_err(db_error)?;
        if closed {
            return Ok(Some(reason));
        }
        if let Some(reason) = initial_endings.get(&id) {
            return Ok(Some((*reason).into()));
        }
    }
    let run_closed:bool=connection.query_row(
        "SELECT run.children_closed_at_ms IS NOT NULL OR run.phase='settled'
         FROM runs run JOIN orchestration_workers worker ON worker.run_id=run.id WHERE worker.id=?1",
        [worker_id],|row|row.get(0),
    ).map_err(db_error)?;
    Ok(run_closed.then(|| "parent_closed".into()))
}
