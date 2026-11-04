//! Startup recovery for state that cannot survive a daemon process exit.

use rusqlite::{params, TransactionBehavior};

use super::super::{db_error, Store};
use super::attempts::settle_worker_attempt_in_transaction;

#[path = "personal_root_recovery.rs"]
mod personal;

#[cfg(test)]
#[path = "personal_root_recovery_tests.rs"]
mod personal_root_recovery_tests;

impl Store {
    /// Settle durable records whose live owner disappeared with the daemon.
    ///
    /// A `working` conversation has an active turn owned by the daemon. No
    /// daemon process survives startup, so each such state is a crash remnant
    /// and becomes `idle` with the worker and receipt recovery in one commit.
    pub fn reconcile_orchestration_on_startup(&self, now_ms: i64) -> Result<usize, String> {
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;

        transaction
            .execute(
                "UPDATE orchestration_delegation_receipts
                 SET state='refused', failure_code='interrupted_before_start',
                     failure_message='Exec restarted before this worker could start.',
                     updated_at_ms=?1
                 WHERE state='pending'",
                params![now_ms],
            )
            .map_err(db_error)?;
        let preserved = personal::preserve(&transaction, now_ms)?;
        let mut stranded: Vec<(String, i64, String)> = transaction
            .prepare(
                "SELECT attempt.worker_id, attempt.generation, attempt.state
                 FROM orchestration_worker_attempts AS attempt
                 JOIN orchestration_workers AS worker ON worker.id = attempt.worker_id
                 WHERE attempt.state IN ('admitting', 'running')
                   AND (worker.parent_worker_id IS NULL OR worker.path IS NULL)",
            )
            .map_err(db_error)?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        stranded.retain(|(worker, _, _)| !preserved.contains(worker));
        for (worker_id, generation, state) in &stranded {
            let reason = if state == "admitting" {
                "interrupted_before_start"
            } else {
                "app_restart"
            };
            settle_worker_attempt_in_transaction(
                &transaction,
                worker_id,
                *generation,
                "stopped",
                Some(reason),
                now_ms,
            )?;
        }

        // `updated_at` is stored in seconds, while daemon timestamps are
        // milliseconds. Every live turn is gone at startup, not just run
        // parents, so plain chats cannot remain permanently unavailable.
        transaction
            .execute(
                "UPDATE conversations
                 SET state='idle', updated_at=?1, entity_version=entity_version+1
                 WHERE state='working'",
                params![now_ms / 1_000],
            )
            .map_err(db_error)?;

        // Older Hosts marked a Run parent failed when its process-local native
        // session disappeared after a crash. Repair only that legacy shape: a
        // failed parent whose child was settled as `app_restart` in this exact
        // transaction. An unrelated failed conversation stays failed, and the
        // scheduler still never re-seats a failed parent.
        transaction
            .execute(
                "UPDATE conversations AS parent
                 SET state='idle', updated_at=?1, entity_version=entity_version+1
                 WHERE parent.state='failed'
                   AND EXISTS(
                     SELECT 1
                     FROM runs AS run
                     JOIN orchestration_workers AS worker ON worker.run_id=run.id
                     JOIN orchestration_worker_attempts AS attempt
                       ON attempt.worker_id=worker.id
                      AND attempt.generation=worker.current_generation
                     WHERE run.parent_conversation_id=parent.id
                       AND run.phase <> 'settled'
                       AND attempt.state='stopped'
                       AND attempt.failure_code='app_restart'
                       AND attempt.ended_at_ms=?2
                   )",
                params![now_ms / 1_000, now_ms],
            )
            .map_err(db_error)?;
        // A lease whose holder has no live attempt is a remnant. A swarm worker that was
        // given a new attempt keeps its lease, since its work is not over.
        transaction
            .execute(
                "DELETE FROM worktree_write_leases WHERE NOT EXISTS (
                   SELECT 1 FROM orchestration_worker_attempts AS attempt
                   WHERE attempt.worker_id = worktree_write_leases.holder_worker_id
                     AND attempt.generation = worktree_write_leases.holder_generation
                     AND attempt.state IN ('admitting', 'running'))",
                [],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(stranded.len())
    }
}
