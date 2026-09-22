use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::admission_support::record_observation;
use super::delivery::record_terminal_outcome;
use super::fallback::capture_managed_fallback_in_transaction;
use super::file_channel::create_terminal_descendant_stop_operation;
use super::mailbox::{mailbox_insert_in_transaction, mailbox_key, terminal_receipt_text};
use super::receipts::settle_receipt_for_worker;

/// A worker attempt that was durably settled because its parent or child
/// conversation was cancelled.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettledConversationWorker {
    pub worker_id: String,
    pub generation: i64,
}

impl Store {
    /// Bind an admitted attempt to the session that will do the work.
    ///
    /// This is the moment a worker becomes visible and the moment it could start
    /// writing, which is why `may_have_mutated` is set here for a
    /// mutation-capable worker rather than when a write is observed. Exec cannot
    /// see individual writes, and assuming none happened is the assumption that
    /// loses somebody's changes.
    pub fn bind_worker_attempt(
        &self,
        worker_id: &str,
        generation: i64,
        conversation_id: Option<&str>,
        terminal_slot_id: Option<&str>,
        now_ms: i64,
    ) -> Result<(), String> {
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE orchestration_worker_attempts
                 SET state = 'running',
                     child_conversation_id = ?3,
                     terminal_slot_id = ?4,
                     started_at_ms = ?5,
                     may_have_mutated = (
                       SELECT CASE WHEN worker.mutation_capability = 'mutating' THEN 1 ELSE 0 END
                       FROM orchestration_workers AS worker WHERE worker.id = ?1
                     )
                 WHERE worker_id = ?1 AND generation = ?2 AND state = 'admitting'",
                params![
                    worker_id,
                    generation,
                    conversation_id,
                    terminal_slot_id,
                    now_ms
                ],
            )
            .map_err(db_error)?;
        if changed == 0 {
            // Not an error the caller can fix: the attempt was already settled,
            // which happens when a cancellation won the race. Leave it settled.
            return Ok(());
        }
        mailbox_insert_in_transaction(
            &transaction,
            worker_id,
            generation,
            "started",
            "Worker started.",
            &mailbox_key("started", worker_id, generation, "started"),
            now_ms,
        )?;
        transaction
            .execute(
                "UPDATE orchestration_workers SET state = 'active', updated_at_ms = ?2
                 WHERE id = ?1 AND current_generation = ?3",
                params![worker_id, now_ms, generation],
            )
            .map_err(db_error)?;
        record_observation(
            &transaction,
            worker_id,
            generation,
            now_ms,
            "working",
            None,
            None,
        )?;
        transaction.commit().map_err(db_error)?;
        Ok(())
    }

    /// Record what a terminal worker is observably doing, fenced on generation.
    ///
    /// This is the durable fact a terminal worker's phase is derived from, since
    /// it has no child conversation. It only ever touches a still-running
    /// attempt of the current generation, so an event from a replaced attempt
    /// cannot repaint its successor. It returns whether the observable state
    /// actually changed, so the caller can avoid waking anyone on a no-op.
    pub fn record_terminal_activity(
        &self,
        worker_id: &str,
        generation: i64,
        activity_state: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        debug_assert!(matches!(
            activity_state,
            "working" | "waiting_input" | "idle"
        ));
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let previous: Option<Option<String>> = transaction
            .query_row(
                "SELECT activity_state FROM orchestration_worker_attempts
                 WHERE worker_id = ?1 AND generation = ?2 AND state = 'running'",
                params![worker_id, generation],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        // No running attempt at this generation: a stale or late signal. Ignore
        // it rather than resurrecting a settled worker.
        let Some(previous) = previous else {
            return Ok(false);
        };
        transaction
            .execute(
                "UPDATE orchestration_worker_attempts
                 SET activity_state = ?3, activity_at_ms = ?4
                 WHERE worker_id = ?1 AND generation = ?2 AND state = 'running'",
                params![worker_id, generation, activity_state, now_ms],
            )
            .map_err(db_error)?;
        let changed = previous.as_deref() != Some(activity_state);
        if changed {
            let phase = match activity_state {
                "waiting_input" => "needs_parent",
                _ => "working",
            };
            record_observation(
                &transaction,
                worker_id,
                generation,
                now_ms,
                phase,
                None,
                None,
            )?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(changed)
    }

    /// Settle one attempt exactly once and release whatever it held.
    ///
    /// Fenced on the generation: an event from an attempt that has already been
    /// replaced cannot change the state of the attempt that replaced it.
    pub fn settle_worker_attempt(
        &self,
        worker_id: &str,
        generation: i64,
        state: &str,
        failure_code: Option<&str>,
        now_ms: i64,
    ) -> Result<bool, String> {
        debug_assert!(matches!(state, "succeeded" | "failed" | "stopped"));
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let changed = settle_worker_attempt_in_transaction(
            &transaction,
            worker_id,
            generation,
            state,
            failure_code,
            now_ms,
        )?;
        transaction.commit().map_err(db_error)?;
        Ok(changed)
    }

    /// Settle every active worker owned by a cancelled conversation.
    ///
    /// A conversation can be either the child worker itself or the direct
    /// parent of a group of workers. The transaction makes UI liveness and
    /// write-lease release authoritative before vendor-session teardown starts.
    pub fn settle_active_workers_for_conversation(
        &self,
        user_id: &str,
        conversation_id: &str,
        now_ms: i64,
    ) -> Result<Vec<SettledConversationWorker>, String> {
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let attempts = transaction
            .prepare(
                "SELECT DISTINCT worker.id,attempt.generation
                 FROM orchestration_workers AS worker
                 JOIN runs AS run ON run.id=worker.run_id
                 JOIN orchestration_worker_attempts AS attempt
                   ON attempt.worker_id=worker.id
                  AND attempt.generation=worker.current_generation
                 WHERE run.user_id=?1
                   AND attempt.state IN ('admitting','running')
                   AND (
                     attempt.child_conversation_id=?2
                     OR run.parent_conversation_id=?2
                   )
                 ORDER BY worker.id",
            )
            .map_err(db_error)?
            .query_map(params![user_id, conversation_id], |row| {
                Ok(SettledConversationWorker {
                    worker_id: row.get(0)?,
                    generation: row.get(1)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        for attempt in &attempts {
            settle_worker_attempt_in_transaction(
                &transaction,
                &attempt.worker_id,
                attempt.generation,
                "stopped",
                Some("user_stopped"),
                now_ms,
            )?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(attempts)
    }
}

pub(super) fn settle_worker_attempt_in_transaction(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    state: &str,
    failure_code: Option<&str>,
    now_ms: i64,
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
    transaction
        .execute(
            "DELETE FROM worktree_write_leases
             WHERE holder_worker_id = ?1 AND holder_generation = ?2",
            params![worker_id, generation],
        )
        .map_err(db_error)?;
    // A timed-out parent question means the worker intentionally stopped at an
    // unresolved decision. Its last assistant message may be that question or
    // an incomplete thought, never a result to capture for the parent.
    if failure_code != Some("parent_question_timeout") {
        capture_managed_fallback_in_transaction(transaction, worker_id, generation, now_ms)?;
    }
    record_terminal_outcome(transaction, worker_id, generation, failure_code, now_ms)?;
    // The terminal receipt is written in the same transaction as the
    // settlement, so every attempt carries exactly one durable terminal
    // outcome even if the process dies immediately afterwards.
    mailbox_insert_in_transaction(
        transaction,
        worker_id,
        generation,
        "terminal",
        &terminal_receipt_text(state, failure_code),
        &mailbox_key("terminal", worker_id, generation, state),
        now_ms,
    )?;
    record_observation(
        transaction,
        worker_id,
        generation,
        now_ms,
        "settled",
        None,
        failure_code,
    )?;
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
