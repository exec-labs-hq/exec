use std::collections::HashSet;

use rusqlite::Connection;

use super::super::db_error;
use super::types::{WorkerLiveness, WorkerView};
use crate::orchestration::types::WorkerRole;

/// Add durable control-plane facts that cannot be inferred from one worker row.
///
/// Pending stop targets outrank runtime telemetry but never terminal attempts.
/// A coordinator waits only while its own turn is idle and a direct child has a
/// live attempt. Neither fact comes from the disposable worker status mirror.
pub(super) fn project_durable_lifecycle(
    connection: &Connection,
    run_id: &str,
    workers: &mut [WorkerView],
) -> Result<(), String> {
    let stopping = pending_stop_targets(connection, run_id)?;
    for worker in workers.iter_mut() {
        // The targets are only unsettled attempts, so a closed or failed
        // conversation is not terminal yet: the attempt settles on confirmed
        // quiescence, and until then the worker is still Stopping.
        if stopping.contains(&(worker.id.clone(), worker.generation)) {
            worker.liveness = WorkerLiveness::Stopping;
        }
    }

    let waiting_parents = parents_with_live_children(connection, run_id)?;
    for worker in workers.iter_mut() {
        if waiting_parents.contains(&worker.id)
            && worker.role == WorkerRole::Orchestrator
            && worker.liveness == WorkerLiveness::Ready
        {
            worker.liveness = WorkerLiveness::WaitingForChildren;
        }
    }
    Ok(())
}

fn pending_stop_targets(
    connection: &Connection,
    run_id: &str,
) -> Result<HashSet<(String, i64)>, String> {
    let mut statement = connection
        .prepare(
            "SELECT target.worker_id,target.generation
             FROM orchestration_stop_operation_targets AS target
             JOIN orchestration_stop_operations AS operation
               ON operation.operation_id=target.operation_id
             JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id=target.worker_id AND attempt.generation=target.generation
             WHERE operation.run_id=?1 AND operation.state='pending'
               AND attempt.state IN ('admitting','running')",
        )
        .map_err(db_error)?;
    let targets = statement
        .query_map([run_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(db_error)?
        .map(|row| row.map_err(db_error))
        .collect();
    targets
}

fn parents_with_live_children(
    connection: &Connection,
    run_id: &str,
) -> Result<HashSet<String>, String> {
    let mut statement = connection
        .prepare(
            "SELECT DISTINCT child.parent_worker_id
             FROM orchestration_workers AS child
             JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id=child.id AND attempt.generation=child.current_generation
             WHERE child.run_id=?1 AND child.parent_worker_id IS NOT NULL
               AND attempt.state IN ('admitting','running')",
        )
        .map_err(db_error)?;
    let parents = statement
        .query_map([run_id], |row| row.get(0))
        .map_err(db_error)?
        .map(|row| row.map_err(db_error))
        .collect();
    parents
}
