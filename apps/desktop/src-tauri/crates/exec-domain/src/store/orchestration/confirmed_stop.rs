//! Settle or release only after the native caller confirmed process quiescence.
use super::attempts::settle_worker_attempt_in_transaction;
use super::stop_operations::StopTarget;
use crate::store::{db_error, Store};
use rusqlite::{params, TransactionBehavior};

impl Store {
    /// Whether any target is live or retains a lease without confirmed quiescence.
    pub fn orchestration_any_live(&self, targets: &[StopTarget]) -> Result<bool, String> {
        let connection = self.lock_connection()?;
        for target in targets {
            let live: bool = connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM orchestration_worker_attempts
                                   WHERE worker_id = ?1 AND generation = ?2
                                     AND state IN ('admitting', 'running'))
                       OR EXISTS(SELECT 1 FROM worktree_write_leases
                                 WHERE holder_worker_id=?1 AND holder_generation=?2)",
                    params![target.worker_id, target.generation],
                    |r| r.get(0),
                )
                .map_err(db_error)?;
            if live {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The caller must hold native stop proof for this exact attempt generation.
    /// A previously failed attempt keeps its failure; only its retained lease is freed.
    pub fn settle_confirmed_worker_stop(
        &self,
        worker_id: &str,
        generation: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM orchestration_workers
                 WHERE id=?1 AND current_generation=?2)",
                params![worker_id, generation],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !current {
            return Ok(false);
        }
        let changed = settle_worker_attempt_in_transaction(
            &transaction,
            worker_id,
            generation,
            "stopped",
            Some("user_stopped"),
            now_ms,
        )?;
        let released = transaction
            .execute(
                "DELETE FROM worktree_write_leases WHERE holder_worker_id=?1 AND holder_generation=?2
             AND EXISTS(SELECT 1 FROM orchestration_worker_attempts attempt
               JOIN orchestration_workers worker ON worker.id=attempt.worker_id
               WHERE attempt.worker_id=?1 AND attempt.generation=?2
                 AND worker.current_generation=?2
                 AND attempt.state='failed' AND attempt.failure_code='quiescence_unconfirmed')",
                params![worker_id, generation],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(changed || released != 0)
    }
}
