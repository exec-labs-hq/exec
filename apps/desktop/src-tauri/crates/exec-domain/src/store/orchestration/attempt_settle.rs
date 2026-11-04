//! Atomic worker settlement with an explicit native-process write-fence policy.

use rusqlite::{params, Connection, TransactionBehavior};

use super::admission_support::record_observation;
use super::finalize::after_settle;
use super::receipts::settle_receipt_for_worker;
use super::stop_operations::create_terminal_descendant_stop_operation;
use crate::store::{db_error, Store};

enum LeaseDisposition {
    Release,
    Retain,
}

pub(super) fn settle_worker_attempt_in_transaction(
    transaction: &Connection,
    worker_id: &str,
    generation: i64,
    state: &str,
    failure_code: Option<&str>,
    now_ms: i64,
) -> Result<bool, String> {
    settle(
        transaction,
        worker_id,
        generation,
        state,
        failure_code,
        now_ms,
        LeaseDisposition::Release,
    )
}

pub(super) fn fail_unquiesced_in_transaction(
    transaction: &Connection,
    worker_id: &str,
    generation: i64,
    now_ms: i64,
) -> Result<bool, String> {
    settle(
        transaction,
        worker_id,
        generation,
        "failed",
        Some("quiescence_unconfirmed"),
        now_ms,
        LeaseDisposition::Retain,
    )
}

impl Store {
    /// Fail an unquiesced current attempt with every ordinary settlement effect,
    /// while retaining its write lease until native teardown is confirmed.
    pub fn fail_unquiesced_worker_attempt(
        &self,
        worker_id: &str,
        generation: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_workers WHERE id=?1 AND current_generation=?2)",
            params![worker_id, generation], |row| row.get(0),
        ).map_err(db_error)?;
        if !current {
            return Ok(false);
        }
        let changed = fail_unquiesced_in_transaction(&transaction, worker_id, generation, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(changed)
    }
}

fn settle(
    transaction: &Connection,
    worker_id: &str,
    generation: i64,
    state: &str,
    failure_code: Option<&str>,
    now_ms: i64,
    lease: LeaseDisposition,
) -> Result<bool, String> {
    debug_assert!(matches!(state, "succeeded" | "failed" | "stopped"));
    let changed = transaction
        .execute(
            "UPDATE orchestration_worker_attempts
             SET state = ?3, failure_code = ?4, ended_at_ms = ?5
             WHERE worker_id = ?1 AND generation = ?2
               AND state IN ('admitting', 'running')",
            params![worker_id, generation, state, failure_code, now_ms],
        )
        .map_err(db_error)?;
    if changed == 0 {
        return Ok(false);
    }
    let (worker_state, status_state) = match state {
        "succeeded" => ("completed", "ready"),
        "stopped" => ("stopped", "stopped"),
        _ => ("failed", "failed"),
    };
    transaction
        .execute(
            "UPDATE orchestration_workers
             SET state = ?2, status_state = ?5, status_updated_at_ms = ?3, updated_at_ms = ?3
             WHERE id = ?1 AND current_generation = ?4",
            params![worker_id, worker_state, now_ms, generation, status_state],
        )
        .map_err(db_error)?;
    if matches!(lease, LeaseDisposition::Release) {
        transaction
            .execute(
                "DELETE FROM worktree_write_leases
                 WHERE holder_worker_id = ?1 AND holder_generation = ?2",
                params![worker_id, generation],
            )
            .map_err(db_error)?;
    }
    record_observation(
        transaction,
        worker_id,
        generation,
        now_ms,
        "settled",
        None,
        failure_code,
    )?;
    after_settle(transaction, worker_id, generation, state, now_ms)?;
    settle_receipt_for_worker(transaction, worker_id, failure_code, now_ms)?;
    // A coordinator is itself a durable parent.  If it becomes terminal while
    // descendants still have live attempts, make their cancellation durable in
    // this same commit.  The daemon performs bounded runtime teardown from the
    // resulting operation, including after a restart.
    create_terminal_descendant_stop_operation(
        transaction,
        worker_id,
        generation,
        failure_code,
        now_ms,
    )?;
    Ok(true)
}

#[cfg(test)]
#[path = "attempt_settle_tests.rs"]
mod tests;
