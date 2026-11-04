use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use super::super::{db_error, Store};
use super::admission_support::record_observation;
pub(super) use super::attempt_settle::settle_worker_attempt_in_transaction;

#[path = "initial_prompt_failure.rs"]
mod initial_prompt_failure;
pub use initial_prompt_failure::InitialPromptFailure;

/// A generation-fenced worker selected for conversation cancellation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationWorker {
    pub worker_id: String,
    pub generation: i64,
}

impl Store {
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
            if activity_state == "waiting_input" {
                maybe_post_terminal_waiting_question(&transaction, worker_id, generation, now_ms)?;
            }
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

    /// Select active workers without releasing their leases or settling them.
    /// Native teardown must succeed before each selected generation settles.
    pub fn active_workers_for_conversation(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Vec<ConversationWorker>, String> {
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
                Ok(ConversationWorker {
                    worker_id: row.get(0)?,
                    generation: row.get(1)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(attempts)
    }
}

type WorkerParentPaths = (String, Option<String>, Option<String>, Option<String>);

fn maybe_post_terminal_waiting_question(
    transaction: &Connection,
    worker_id: &str,
    generation: i64,
    now_ms: i64,
) -> Result<(), String> {
    let row: Option<WorkerParentPaths> = transaction
        .query_row(
            "SELECT worker.run_id, worker.path, worker.parent_worker_id, parent.path
             FROM orchestration_workers AS worker
             LEFT JOIN orchestration_workers AS parent ON parent.id = worker.parent_worker_id
             WHERE worker.id = ?1",
            params![worker_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(db_error)?;
    let Some((run_id, Some(worker_path), Some(parent_id), Some(parent_path))) = row else {
        return Ok(());
    };
    let key = format!("perm:{worker_id}:{generation}:{now_ms}");
    let text = format!("{worker_path} is waiting at a terminal input prompt.");
    let _ = super::messages::insert_message(
        transaction,
        &super::messages::NewMessage {
            run_id: &run_id,
            from: super::messages::Sender {
                kind: crate::orchestration::message::SenderKind::System,
                worker_id: Some(worker_id),
                generation: Some(generation),
                path: &worker_path,
            },
            to_worker_id: &parent_id,
            to_path: &parent_path,
            relation: crate::orchestration::message::Relation::System,
            kind: crate::orchestration::message::MessageKind::Question,
            authority: crate::orchestration::message::Authority::Advisory,
            re_message_id: None,
            interrupt: false,
            outcome: None,
            metrics_json: None,
            text: &text,
            artifacts_json: "[]",
            idempotency_key: &key,
            event: None,
            about_worker_id: Some(worker_id),
            result_source: None,
            report_id: None,
            now_ms,
        },
    )?;
    Ok(())
}
