use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use super::queued;
use super::records::OperationInsert;
use super::tree::{active_targets, scope_for, scope_rows, target_meta, tree_version};
use super::{
    StopOperation, StopOperationCause, StopOperationStart, StopPreview, StopTarget,
    STOP_OPERATION_STALE,
};
use crate::store::{db_error, Store};

fn queued_below_len(rows: &[super::tree::ScopeRow]) -> i64 {
    queued::queued_only(rows).len() as i64
}

pub(super) use super::records::operation_from_connection;

pub(super) fn pending_operation_for_target(
    connection: &Connection,
    run_id: &str,
    worker_id: &str,
    generation: i64,
) -> Result<Option<String>, String> {
    connection
        .query_row(
            "SELECT operation_id FROM orchestration_stop_operations
             WHERE run_id=?1 AND target_worker_id=?2 AND target_generation=?3
               AND state='pending'",
            params![run_id, worker_id, generation],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)
}

pub(super) fn any_pending_target(
    connection: &Connection,
    targets: &[StopTarget],
) -> Result<bool, String> {
    for target in targets {
        let pending: i64 = connection
            .query_row(
                "SELECT EXISTS(
                   SELECT 1
                   FROM orchestration_stop_operation_targets AS target
                   JOIN orchestration_stop_operations AS operation
                     ON operation.operation_id=target.operation_id
                   WHERE target.worker_id=?1 AND target.generation=?2
                     AND operation.state='pending'
                 )",
                params![target.worker_id, target.generation],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if pending != 0 {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn insert_operation(
    transaction: &Connection,
    input: &OperationInsert<'_>,
) -> Result<String, String> {
    let operation_id = format!("stop_{}", uuid::Uuid::new_v4());
    transaction
        .execute(
            "INSERT INTO orchestration_stop_operations(
               operation_id,run_id,target_worker_id,target_generation,scope,cause,state,target_count,created_at_ms
             ) VALUES(?1,?2,?3,?4,?5,?6,'pending',?7,?8)",
            params![
                operation_id,
                input.run_id,
                input.target_worker_id,
                input.target_generation,
                input.scope.as_str(),
                input.cause.as_str(),
                input.targets.len() as i64,
                input.now_ms,
            ],
        )
        .map_err(db_error)?;
    for target in input.targets {
        transaction
            .execute(
                "INSERT INTO orchestration_stop_operation_targets(
                   operation_id,worker_id,generation,may_have_mutated
                 ) VALUES(?1,?2,?3,?4)",
                params![
                    operation_id,
                    target.worker_id,
                    target.generation,
                    i64::from(target.may_have_mutated),
                ],
            )
            .map_err(db_error)?;
    }
    Ok(operation_id)
}

impl Store {
    /// Compute the exact active attempts a confirmation would stop.
    pub fn stop_preview(&self, user_id: &str, worker_id: &str) -> Result<StopPreview, String> {
        let connection = self.lock_connection()?;
        if let Some(queued) = queued::resolve(&connection, user_id, worker_id)? {
            return Ok(queued::preview(&queued));
        }
        // A stale queued alias that was promoted resolves to its canonical worker.
        let canonical = worker_id.strip_prefix("queued_").unwrap_or(worker_id);
        let target = target_meta(&connection, user_id, worker_id)?
            .or(target_meta(&connection, user_id, canonical)?)
            .ok_or_else(|| "That worker is unavailable.".to_string())?;
        let scope = scope_for(target.target_kind);
        let mut rows = scope_rows(&connection, &target.run_id, &target.worker_id, scope)?;
        let queued_below = queued::below(&connection, &target.run_id, &target.worker_id, scope)?;
        rows.extend(queued_below);
        let targets = active_targets(&rows);
        let queued_count = queued_below_len(&rows);
        if targets.is_empty() && queued_count == 0 {
            return Err("That worker is no longer active.".to_string());
        }
        let canonical = target.worker_id.clone();
        Ok(StopPreview {
            run_id: target.run_id,
            worker_id: target.worker_id,
            target_kind: target.target_kind,
            scope,
            active_target_count: targets.len() as i64 + queued_count,
            active_descendant_count: targets
                .iter()
                .filter(|candidate| candidate.worker_id != canonical)
                .count() as i64
                + queued_count,
            may_have_partial_changes: targets.iter().any(|target| target.may_have_mutated),
            tree_version: tree_version(scope, &rows),
        })
    }

    /// Persist one user-confirmed stop intent after checking the tree version.
    pub fn begin_stop_operation(
        &self,
        user_id: &str,
        worker_id: &str,
        expected_tree_version: &str,
        now_ms: i64,
    ) -> Result<StopOperationStart, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if let Some(queued) = queued::resolve(&transaction, user_id, worker_id)? {
            let started = queued::begin(&transaction, &queued, expected_tree_version, now_ms)?;
            transaction.commit().map_err(db_error)?;
            return Ok(started);
        }
        if let Some(settled) = queued::settled_or_stale(&transaction, user_id, worker_id)? {
            return Ok(settled);
        }
        let target = target_meta(&transaction, user_id, worker_id)?
            .ok_or_else(|| "That worker is unavailable.".to_string())?;
        if let Some(operation_id) = pending_operation_for_target(
            &transaction,
            &target.run_id,
            &target.worker_id,
            target.generation,
        )? {
            let operation = operation_from_connection(&transaction, &operation_id)?
                .ok_or_else(|| "The stop operation is unavailable.".to_string())?;
            transaction.commit().map_err(db_error)?;
            return Ok(StopOperationStart {
                operation,
                created: false,
            });
        }
        let scope = scope_for(target.target_kind);
        let mut rows = scope_rows(&transaction, &target.run_id, &target.worker_id, scope)?;
        let queued_below = queued::below(&transaction, &target.run_id, &target.worker_id, scope)?;
        rows.extend(queued_below.iter().cloned());
        if tree_version(scope, &rows) != expected_tree_version {
            return Err(STOP_OPERATION_STALE.to_string());
        }
        let targets = active_targets(&rows);
        if targets.is_empty() {
            if queued_below.is_empty() {
                return Err("That worker is no longer active.".to_string());
            }
            queued::cancel_below(&transaction, &target.run_id, &queued_below, now_ms)?;
            let started = queued::record_queue_only(
                &transaction,
                &target.run_id,
                &target.worker_id,
                target.generation,
                scope,
                &queued_below,
                now_ms,
            )?;
            transaction.commit().map_err(db_error)?;
            return Ok(started);
        }
        if any_pending_target(&transaction, &targets)? {
            return Err("A related stop is already in progress.".to_string());
        }
        queued::cancel_below(&transaction, &target.run_id, &queued_below, now_ms)?;
        let operation_id = insert_operation(
            &transaction,
            &OperationInsert {
                run_id: &target.run_id,
                target_worker_id: &target.worker_id,
                target_generation: target.generation,
                scope,
                cause: StopOperationCause::UserStopped,
                targets: &targets,
                now_ms,
            },
        )?;
        let operation = operation_from_connection(&transaction, &operation_id)?
            .ok_or_else(|| "The stop operation is unavailable.".to_string())?;
        transaction.commit().map_err(db_error)?;
        Ok(StopOperationStart {
            operation,
            created: true,
        })
    }

    /// List accepted cancellation commands that still need runtime teardown.
    pub fn pending_stop_operations(&self) -> Result<Vec<StopOperation>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT operation_id FROM orchestration_stop_operations
                 WHERE state='pending' ORDER BY created_at_ms,operation_id",
            )
            .map_err(db_error)?;
        let ids = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(db_error)?
            .map(|row| row.map_err(db_error))
            .collect::<Result<Vec<_>, _>>()?;
        ids.into_iter()
            .map(|id| {
                operation_from_connection(&connection, &id)?
                    .ok_or_else(|| "The stop operation is unavailable.".to_string())
            })
            .collect()
    }
}
