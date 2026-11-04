//! Undo T5 for one worker whose Host session could not be attached yet.
//!
//! The Host refuses a session only when it is full, and creates nothing when it
//! does. So the worker's own bind can be taken back: same worker, generation and
//! conversation, capability revoked, attempt `admitting` again for the next pass.
//! A stop owns the worker once it exists, so a stopped or settling worker is never
//! brought back; the caller then lets the existing failure path decide.

use rusqlite::{params, TransactionBehavior};

use crate::store::{db_error, Store};

impl Store {
    /// Returns whether the bind was deferred. `false` changes nothing.
    pub fn orchestration_defer_bind(
        &self,
        worker_id: &str,
        generation: i64,
        conversation_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let live: bool = transaction
            .query_row(
                "SELECT EXISTS(
                   SELECT 1 FROM orchestration_worker_attempts AS attempt
                   JOIN orchestration_workers AS worker
                     ON worker.id = attempt.worker_id AND worker.current_generation = attempt.generation
                   JOIN runs AS run ON run.id = worker.run_id
                   JOIN conversations AS child ON child.id = attempt.child_conversation_id
                   WHERE attempt.worker_id = ?1 AND attempt.generation = ?2
                     AND attempt.state = 'running' AND attempt.child_conversation_id = ?3
                     AND worker.state = 'active' AND worker.turn_phase <> 'settling'
                     AND worker.children_closed_at_ms IS NULL
                     AND run.children_closed_at_ms IS NULL AND run.phase <> 'settled'
                     AND child.state NOT IN ('closed', 'failed')
                     AND child.deleted_at IS NULL AND child.archived_at IS NULL
                     AND NOT EXISTS(
                       SELECT 1 FROM orchestration_stop_operation_targets AS target
                       JOIN orchestration_stop_operations AS operation
                         ON operation.operation_id = target.operation_id
                       WHERE target.worker_id = worker.id AND target.generation = attempt.generation
                         AND operation.run_id = run.id
                         AND operation.state IN ('pending', 'completed')))",
                params![worker_id, generation, conversation_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !live {
            return Ok(false);
        }
        transaction
            .execute(
                "UPDATE mcp_conversation_capabilities
                 SET revoked_at_ms = COALESCE(revoked_at_ms, ?2) WHERE conversation_id = ?1",
                params![conversation_id, now_ms],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE orchestration_worker_attempts
                 SET state = 'admitting', may_have_mutated = 0
                 WHERE worker_id = ?1 AND generation = ?2",
                params![worker_id, generation],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE orchestration_workers SET state = 'starting', updated_at_ms = ?3
                 WHERE id = ?1 AND current_generation = ?2",
                params![worker_id, generation, now_ms],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }
}
