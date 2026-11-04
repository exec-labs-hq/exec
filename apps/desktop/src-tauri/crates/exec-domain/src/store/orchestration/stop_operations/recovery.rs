use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use super::operations::{
    any_pending_target, insert_operation, operation_from_connection, pending_operation_for_target,
};
use super::records::OperationInsert;
use super::tree::{active_targets, scope_rows};
use super::{StopOperationCause, StopScope};
use crate::orchestration::types::WorkerRole;
use crate::store::{db_error, Store};

/// Record the cancellation of the surviving descendants of a coordinator that
/// became terminal outside an already accepted stop operation.
pub(crate) fn create_terminal_descendant_stop_operation(
    transaction: &Connection,
    worker_id: &str,
    generation: i64,
    failure_code: Option<&str>,
    now_ms: i64,
) -> Result<(), String> {
    let coordinator: Option<(String, Option<String>, String)> = transaction
        .query_row(
            "SELECT run_id,parent_worker_id,role FROM orchestration_workers
             WHERE id=?1 AND current_generation=?2",
            params![worker_id, generation],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(db_error)?;
    let Some((run_id, parent_worker_id, role)) = coordinator else {
        return Ok(());
    };
    if role != WorkerRole::Orchestrator.as_str() {
        return Ok(());
    }
    if pending_operation_for_target(transaction, &run_id, worker_id, generation)?.is_some() {
        return Ok(());
    }
    let scope = if parent_worker_id.is_none() {
        StopScope::Run
    } else {
        StopScope::Branch
    };
    let rows = scope_rows(transaction, &run_id, worker_id, scope)?;
    let targets = active_targets(&rows);
    if targets.is_empty() || any_pending_target(transaction, &targets)? {
        return Ok(());
    }
    let cause = if failure_code == Some("user_stopped") {
        StopOperationCause::UserStopped
    } else {
        StopOperationCause::CoordinatorTerminal
    };
    insert_operation(
        transaction,
        &OperationInsert {
            run_id: &run_id,
            target_worker_id: worker_id,
            target_generation: generation,
            scope,
            cause,
            targets: &targets,
            now_ms,
        },
    )?;
    Ok(())
}

impl Store {
    /// Complete only after every immutable target is terminal and holds no lease.
    pub fn complete_stop_operation(&self, operation_id: &str, now_ms: i64) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let operation = operation_from_connection(&transaction, operation_id)?
            .ok_or_else(|| "The stop operation is unavailable.".to_string())?;
        if operation.state != "pending" {
            transaction.commit().map_err(db_error)?;
            return Ok(false);
        }
        let live_target_count: i64 = transaction
            .query_row(
                "SELECT COUNT(*)
                 FROM orchestration_stop_operation_targets AS target
                 WHERE target.operation_id=?1 AND (
                   EXISTS(SELECT 1 FROM orchestration_worker_attempts AS attempt
                     WHERE attempt.worker_id=target.worker_id AND attempt.generation=target.generation
                       AND attempt.state IN ('admitting','running'))
                   OR EXISTS(SELECT 1 FROM worktree_write_leases AS lease
                     WHERE lease.holder_worker_id=target.worker_id
                       AND lease.holder_generation=target.generation)
                   OR EXISTS(SELECT 1 FROM orchestration_worker_attempts attempt
                     JOIN orchestration_workers worker ON worker.id=attempt.worker_id
                     JOIN runs run ON run.id=worker.run_id
                     JOIN orchestration_stop_operations cleanup ON cleanup.operation_id=target.operation_id
                       AND cleanup.run_id=run.id
                     JOIN threads thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
                     JOIN conversations parent ON parent.id=run.parent_conversation_id
                       AND parent.user_id=run.user_id AND parent.thread_id=run.thread_id
                     JOIN conversations child ON child.id=attempt.child_conversation_id
                       AND child.user_id=run.user_id AND child.thread_id=run.thread_id
                     WHERE attempt.worker_id=target.worker_id AND attempt.generation=target.generation
                       AND worker.parent_worker_id IS NOT NULL AND attempt.interface_mode='managed'
                       AND attempt.state='failed' AND attempt.failure_code='quiescence_unconfirmed'
                       AND child.state<>'closed' AND parent.purpose='personal'
                       AND thread.kind='task' AND thread.repository_id IS NULL AND thread.branch=''
                       AND thread.loop_id IS NULL AND run.trigger='chat'
                       AND run.repository_id IS NULL AND run.loop_id IS NULL))",
                [operation_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if live_target_count != 0 {
            transaction.commit().map_err(db_error)?;
            return Ok(false);
        }
        let changed = transaction
            .execute(
                "UPDATE orchestration_stop_operations
                 SET state='completed',completed_at_ms=?2
                 WHERE operation_id=?1 AND state='pending'",
                params![operation_id, now_ms],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(changed != 0)
    }
}
