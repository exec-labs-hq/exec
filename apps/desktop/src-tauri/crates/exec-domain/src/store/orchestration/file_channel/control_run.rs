use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::super::{db_error, Store};
use super::super::admission_support::ensure_active_run;
use super::super::types::MAX_TASK_BYTES;

/// Inputs that identify one conversation's durable control root.
#[derive(Debug, Clone, Copy)]
pub struct ControlRunRequest<'a> {
    pub user_id: &'a str,
    pub thread_id: &'a str,
    pub conversation_id: &'a str,
    /// The initial Goal objective.  A conversation title is a safe fallback
    /// when no first user turn exists yet.
    pub objective: &'a str,
    pub now_ms: i64,
}

/// The durable root identity that a launcher binds into its environment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlRun {
    pub run_id: String,
    pub worker_id: String,
    pub generation: i64,
    /// Present only when this allocation also made the Goal durable.
    pub tracking_key: Option<String>,
}

impl Store {
    /// Allocate or recover exactly one root orchestrator for a conversation.
    ///
    /// The transaction covers both the live Run lookup and the partial-unique
    /// root row, so create and resume converge on one stable identity.
    pub fn ensure_control_run(&self, request: ControlRunRequest<'_>) -> Result<ControlRun, String> {
        let objective = request.objective.trim();
        if request.user_id.is_empty()
            || request.thread_id.is_empty()
            || request.conversation_id.is_empty()
            || objective.is_empty()
            || objective.len() > MAX_TASK_BYTES
        {
            return Err("The control run is invalid.".to_string());
        }

        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let harness_id: Option<String> = transaction
            .query_row(
                "SELECT harness_id FROM conversations
                 WHERE id=?1 AND user_id=?2 AND thread_id=?3 AND deleted_at IS NULL",
                params![request.conversation_id, request.user_id, request.thread_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let harness_id =
            harness_id.ok_or_else(|| "That conversation is unavailable.".to_string())?;
        let run = ensure_active_run(
            &transaction,
            request.user_id,
            request.thread_id,
            request.conversation_id,
            objective,
            request.now_ms,
        )?;
        let existing: Option<(String, i64, bool)> = transaction
            .query_row(
                "SELECT worker.id,worker.current_generation,
                        EXISTS(SELECT 1 FROM orchestration_worker_attempts AS attempt
                               WHERE attempt.worker_id=worker.id
                                 AND attempt.generation=worker.current_generation
                                 AND attempt.state IN ('admitting','running'))
                 FROM orchestration_workers AS worker
                 WHERE worker.run_id=?1 AND worker.parent_worker_id IS NULL
                   AND worker.role='orchestrator'",
                [&run.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db_error)?;
        let (worker_id, generation) = match existing {
            Some((worker_id, generation, true)) => (worker_id, generation),
            // The daemon that owned this root's attempt is gone (startup
            // settles it as stopped). Resuming the chat starts the same root's
            // next generation, so the file channel accepts it again.
            Some((worker_id, generation, false)) => {
                let next = generation + 1;
                transaction
                    .execute(
                        "UPDATE orchestration_workers
                         SET current_generation=?2, state='active', status_state=NULL,
                             status_headline=NULL, status_updated_at_ms=NULL, updated_at_ms=?3
                         WHERE id=?1",
                        params![worker_id, next, request.now_ms],
                    )
                    .map_err(db_error)?;
                start_root_attempt(
                    &transaction,
                    &worker_id,
                    next,
                    &harness_id,
                    request.conversation_id,
                    request.now_ms,
                )?;
                (worker_id, next)
            }
            None => {
                let worker_id = format!("control_{}", uuid::Uuid::new_v4());
                transaction
                    .execute(
                        "INSERT INTO orchestration_workers(
                           id,run_id,parent_worker_id,role,role_id,role_name,planner,
                           mutation_capability,title,task,state,current_generation,
                           created_at_ms,updated_at_ms
                         ) VALUES(?1,?2,NULL,'orchestrator','orchestrator','Orchestrator',0,
                                  'read_only','Orchestrator',?3,'active',1,?4,?4)",
                        params![worker_id, run.id, objective, request.now_ms],
                    )
                    .map_err(db_error)?;
                start_root_attempt(
                    &transaction,
                    &worker_id,
                    1,
                    &harness_id,
                    request.conversation_id,
                    request.now_ms,
                )?;
                (worker_id, 1)
            }
        };
        transaction.commit().map_err(db_error)?;
        Ok(ControlRun {
            run_id: run.id,
            worker_id,
            generation,
            tracking_key: run.tracking_key,
        })
    }

    /// Read the existing root without creating a new Goal or Run.
    pub fn control_run_for_conversation(
        &self,
        user_id: &str,
        thread_id: &str,
        conversation_id: &str,
    ) -> Result<Option<ControlRun>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT run.id,worker.id,worker.current_generation
                 FROM runs AS run
                 JOIN orchestration_workers AS worker ON worker.run_id=run.id
                 WHERE run.user_id=?1 AND run.thread_id=?2
                   AND run.parent_conversation_id=?3 AND run.phase<>'settled'
                   AND worker.parent_worker_id IS NULL AND worker.role='orchestrator'",
                params![user_id, thread_id, conversation_id],
                |row| {
                    Ok(ControlRun {
                        run_id: row.get(0)?,
                        worker_id: row.get(1)?,
                        generation: row.get(2)?,
                        tracking_key: None,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// Compensate a root allocated for a conversation that failed before its
    /// native harness session started. No external process can own this root
    /// yet, so its worker and Run can become terminal together.
    pub fn abort_control_run_for_conversation(
        &self,
        user_id: &str,
        thread_id: &str,
        conversation_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let control = self
            .lock_connection()?
            .query_row(
                "SELECT run.id,run.version,worker.id,worker.current_generation
                 FROM runs AS run
                 JOIN orchestration_workers AS worker ON worker.run_id=run.id
                 WHERE run.user_id=?1 AND run.thread_id=?2
                   AND run.parent_conversation_id=?3 AND run.phase<>'settled'
                   AND worker.parent_worker_id IS NULL AND worker.role='orchestrator'",
                params![user_id, thread_id, conversation_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let Some((run_id, version, worker_id, generation)) = control else {
            return Ok(());
        };
        let _ = self.settle_worker_attempt(
            &worker_id,
            generation,
            "failed",
            Some("planning_setup_failed"),
            now_ms,
        )?;
        self.stop_goal_run(user_id, &run_id, version, now_ms)?;
        Ok(())
    }
}

/// Record `generation` of a root orchestrator as running in `conversation_id`.
fn start_root_attempt(
    transaction: &rusqlite::Transaction<'_>,
    worker_id: &str,
    generation: i64,
    harness_id: &str,
    conversation_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    transaction
        .execute(
            "INSERT INTO orchestration_worker_attempts(
               worker_id,generation,candidate_position,interface_mode,harness_id,
               child_conversation_id,state,may_have_mutated,started_at_ms
             ) VALUES(?1,?2,0,'managed',?3,?4,'running',0,?5)",
            params![worker_id, generation, harness_id, conversation_id, now_ms],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "INSERT INTO orchestration_worker_observations(
               worker_id,generation,sequence,observed_at_ms,phase,activity_text,reason_code
             ) VALUES(?1,?2,1,?3,'working',NULL,NULL)",
            params![worker_id, generation, now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}
