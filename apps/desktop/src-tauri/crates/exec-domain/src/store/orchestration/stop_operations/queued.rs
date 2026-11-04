//! Stopping work that is still queued. The queue row has not become a worker yet,
//! so the Stop is settled in one transaction: the item materializes as the same
//! stopped worker (`queue_id` is the worker id) and the operation is recorded
//! completed, so a repeated confirmation finds it and nothing can start later.

use rusqlite::{params, Connection, OptionalExtension};

use super::operations::insert_operation;
use super::records::OperationInsert;
use super::tree::tree_version;
use super::{
    StopOperationCause, StopOperationStart, StopPreview, StopScope, StopTarget, StopTargetKind,
    STOP_OPERATION_STALE,
};
use crate::orchestration::types::WorkerRole;
use crate::store::db_error;
use crate::store::orchestration::dispatch_apply::cancel_queued;
use crate::store::orchestration::stop_operations::operations::operation_from_connection;
use crate::store::orchestration::stop_operations::tree::ScopeRow;

const VIEW_PREFIX: &str = "queued_";

/// A queue row the caller owns, resolved from either the view id or `queue_id`.
pub(super) struct QueuedTarget {
    pub run_id: String,
    pub queue_id: String,
    rows: Vec<ScopeRow>,
}

fn queued_row(queue_id: &str, parent: Option<String>, role: Option<String>) -> ScopeRow {
    ScopeRow {
        worker_id: format!("{VIEW_PREFIX}{queue_id}"),
        parent_worker_id: parent,
        role: role
            .as_deref()
            .and_then(WorkerRole::parse)
            .unwrap_or(WorkerRole::Worker),
        generation: 0,
        attempt_state: Some("queued".to_string()),
        may_have_mutated: false,
    }
}

/// Own the queue row only if the user owns its Run (not just the thread name).
pub(super) fn resolve(
    connection: &Connection,
    user_id: &str,
    worker_id: &str,
) -> Result<Option<QueuedTarget>, String> {
    let queue_id = worker_id.strip_prefix(VIEW_PREFIX).unwrap_or(worker_id);
    let found: Option<(String, Option<String>, Option<String>)> = connection
        .query_row(
            "SELECT parent.run_id,queued.parent_worker_id,queued.tree_role
             FROM orchestration_queued_requests AS queued
             JOIN orchestration_workers AS parent ON parent.id=queued.parent_worker_id
             JOIN runs AS run ON run.id=parent.run_id
             WHERE queued.queue_id=?1 AND queued.user_id=?2 AND run.user_id=?2
               AND run.thread_id=queued.thread_id AND queued.parent_run_id=parent.run_id",
            params![queue_id, user_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(db_error)?;
    Ok(found.map(|(run_id, parent, role)| QueuedTarget {
        run_id,
        queue_id: queue_id.to_string(),
        rows: vec![queued_row(queue_id, parent, role)],
    }))
}

impl QueuedTarget {
    pub fn version(&self) -> String {
        tree_version(StopScope::Worker, &self.rows)
    }
}

pub(super) fn queued_only(rows: &[ScopeRow]) -> Vec<ScopeRow> {
    rows.iter()
        .filter(|row| row.attempt_state.as_deref() == Some("queued"))
        .cloned()
        .collect()
}

pub(super) fn preview(target: &QueuedTarget) -> StopPreview {
    StopPreview {
        run_id: target.run_id.clone(),
        worker_id: format!("{VIEW_PREFIX}{}", target.queue_id),
        target_kind: StopTargetKind::LeafWorker,
        scope: StopScope::Worker,
        active_target_count: 1,
        active_descendant_count: 0,
        may_have_partial_changes: false,
        tree_version: target.version(),
    }
}

/// The caller's queue row is gone: either this Stop already settled it, or it was
/// promoted and the confirmation is stale. Never stop a different worker.
/// Only the prefixed view id replays; a canonical `w_*` id is a normal worker.
pub(super) fn settled_or_stale(
    connection: &Connection,
    user_id: &str,
    worker_id: &str,
) -> Result<Option<StopOperationStart>, String> {
    let Some(queue_id) = worker_id.strip_prefix(VIEW_PREFIX) else {
        return Ok(None);
    };
    let stopped: Option<String> = connection
        .query_row(
            "SELECT operation.operation_id
             FROM orchestration_stop_operations AS operation
             JOIN orchestration_workers AS worker ON worker.id=operation.target_worker_id
             JOIN runs AS run ON run.id=worker.run_id
             WHERE operation.target_worker_id=?1 AND run.user_id=?2
               AND operation.cause='user_stopped' AND operation.scope='worker'
               AND operation.state='completed'
               AND operation.target_generation=worker.current_generation
               AND worker.state='stopped'
             ORDER BY operation.created_at_ms LIMIT 1",
            params![queue_id, user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    if let Some(operation_id) = stopped {
        let operation = operation_from_connection(connection, &operation_id)?
            .ok_or_else(|| "The stop operation is unavailable.".to_string())?;
        return Ok(Some(StopOperationStart {
            operation,
            created: false,
        }));
    }
    let promoted: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_workers AS worker
               JOIN runs AS run ON run.id=worker.run_id
               WHERE worker.id=?1 AND run.user_id=?2)",
            params![queue_id, user_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if promoted {
        return Err(STOP_OPERATION_STALE.to_string());
    }
    Ok(None)
}

pub(super) fn begin(
    connection: &Connection,
    target: &QueuedTarget,
    expected_tree_version: &str,
    now_ms: i64,
) -> Result<StopOperationStart, String> {
    if target.version() != expected_tree_version {
        return Err(STOP_OPERATION_STALE.to_string());
    }
    cancel_queued(connection, &target.run_id, &target.queue_id, now_ms)?;
    let stop = StopTarget {
        worker_id: target.queue_id.clone(),
        generation: 1,
        may_have_mutated: false,
    };
    record_completed(
        connection,
        &OperationInsert {
            run_id: &target.run_id,
            target_worker_id: &target.queue_id,
            target_generation: 1,
            scope: StopScope::Worker,
            cause: StopOperationCause::UserStopped,
            targets: std::slice::from_ref(&stop),
            now_ms,
        },
    )
}

/// Queue-only Branch or Run Stop: no attempt is running, so the cancelled items are
/// the targets and the operation is durable and already complete.
pub(super) fn record_queue_only(
    connection: &Connection,
    run_id: &str,
    target_worker_id: &str,
    target_generation: i64,
    scope: StopScope,
    queued: &[ScopeRow],
    now_ms: i64,
) -> Result<StopOperationStart, String> {
    let targets: Vec<StopTarget> = queued
        .iter()
        .map(|row| StopTarget {
            worker_id: row
                .worker_id
                .strip_prefix(VIEW_PREFIX)
                .unwrap_or(&row.worker_id)
                .to_string(),
            generation: 1,
            may_have_mutated: false,
        })
        .collect();
    record_completed(
        connection,
        &OperationInsert {
            run_id,
            target_worker_id,
            target_generation,
            scope,
            cause: StopOperationCause::UserStopped,
            targets: &targets,
            now_ms,
        },
    )
}

fn record_completed(
    connection: &Connection,
    input: &OperationInsert<'_>,
) -> Result<StopOperationStart, String> {
    let now_ms = input.now_ms;
    let operation_id = insert_operation(connection, input)?;
    connection
        .execute(
            "UPDATE orchestration_stop_operations SET state='completed',completed_at_ms=?2
             WHERE operation_id=?1",
            params![operation_id, now_ms],
        )
        .map_err(db_error)?;
    let operation = operation_from_connection(connection, &operation_id)?
        .ok_or_else(|| "The stop operation is unavailable.".to_string())?;
    Ok(StopOperationStart {
        operation,
        created: true,
    })
}

/// Queued items under a Branch or Run target. They join the tree version so a
/// confirmation sees them, and a confirmed Stop cancels them so none starts later.
pub(super) fn below(
    connection: &Connection,
    run_id: &str,
    worker_id: &str,
    scope: StopScope,
) -> Result<Vec<ScopeRow>, String> {
    if scope == StopScope::Worker {
        return Ok(Vec::new());
    }
    let mut statement = connection
        .prepare(
            "SELECT queued.queue_id,queued.parent_worker_id,queued.tree_role
             FROM orchestration_queued_requests AS queued
             JOIN orchestration_workers AS parent ON parent.id=queued.parent_worker_id
             JOIN orchestration_workers AS target ON target.id=?2
             JOIN runs AS run ON run.id=parent.run_id
             WHERE parent.run_id=?1 AND target.run_id=?1
               AND queued.parent_run_id=parent.run_id AND queued.user_id=run.user_id
               AND queued.thread_id=run.thread_id
               AND (?3='run' OR parent.id=target.id OR parent.path=target.path
                    OR (parent.path > target.path || '/' AND parent.path < target.path || '0'))
             ORDER BY queued.created_at_ms,queued.queue_id",
        )
        .map_err(db_error)?;
    let rows = statement
        .query_map(params![run_id, worker_id, scope.as_str()], |row| {
            Ok(queued_row(
                &row.get::<_, String>(0)?,
                row.get(1)?,
                row.get(2)?,
            ))
        })
        .map_err(db_error)?
        .map(|row| row.map_err(db_error))
        .collect();
    rows
}

pub(super) fn cancel_below(
    connection: &Connection,
    run_id: &str,
    rows: &[ScopeRow],
    now_ms: i64,
) -> Result<(), String> {
    for row in rows
        .iter()
        .filter(|row| row.attempt_state.as_deref() == Some("queued"))
    {
        let id = row
            .worker_id
            .strip_prefix(VIEW_PREFIX)
            .unwrap_or(&row.worker_id);
        cancel_queued(connection, run_id, id, now_ms)?;
    }
    Ok(())
}
