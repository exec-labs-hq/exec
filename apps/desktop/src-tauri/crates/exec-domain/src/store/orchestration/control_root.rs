use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::admission_support::ensure_active_run;
use super::types::MAX_TASK_BYTES;
use crate::store::{db_error, Store};

/// Inputs that identify one conversation's durable control root.
#[derive(Debug, Clone, Copy)]
pub struct ControlRunRequest<'a> {
    pub user_id: &'a str,
    pub thread_id: &'a str,
    pub conversation_id: &'a str,
    /// The initial Loop objective.  A conversation title is a safe fallback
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
        let (worker_id, generation) = upsert_root_worker(
            &transaction,
            &run.id,
            objective,
            &harness_id,
            request.conversation_id,
            request.now_ms,
        )?;
        transaction.commit().map_err(db_error)?;
        Ok(ControlRun {
            run_id: run.id,
            worker_id,
            generation,
        })
    }

    /// Read the existing root without creating a new Loop or Run.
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
        let control: Option<(String, i64, String, i64)> = self
            .lock_connection()?
            .query_row(
                "SELECT run.id,run.version,worker.id,worker.current_generation
                 FROM runs AS run
                 JOIN orchestration_workers AS worker ON worker.run_id=run.id
                 WHERE run.user_id=?1 AND run.thread_id=?2
                   AND run.parent_conversation_id=?3 AND run.phase<>'settled'
                   AND worker.parent_worker_id IS NULL AND worker.role='orchestrator'",
                params![user_id, thread_id, conversation_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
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
        self.stop_loop_run(user_id, &run_id, version, now_ms)?;
        Ok(())
    }
}

/// Record `generation` of a root orchestrator as running in `conversation_id`.
fn start_root_attempt(
    connection: &rusqlite::Connection,
    worker_id: &str,
    generation: i64,
    harness_id: &str,
    conversation_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO orchestration_worker_attempts(
               worker_id,generation,candidate_position,interface_mode,harness_id,
               child_conversation_id,state,may_have_mutated,started_at_ms
             ) VALUES(?1,?2,0,'managed',?3,?4,'running',0,?5)",
            params![worker_id, generation, harness_id, conversation_id, now_ms],
        )
        .map_err(db_error)?;
    connection
        .execute(
            "INSERT INTO orchestration_worker_observations(
               worker_id,generation,sequence,observed_at_ms,phase,activity_text,reason_code
             ) VALUES(?1,?2,1,?3,'working',NULL,NULL)",
            params![worker_id, generation, now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}

/// Ensure a Loop Run conversation has a live `/root` orchestrator worker row in `run_id`.
pub(in crate::store) fn ensure_run_root_in(
    connection: &rusqlite::Connection,
    thread_id: &str,
    conversation_id: &str,
    run_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    let is_child: bool = connection
        .query_row(
            "SELECT EXISTS(
               SELECT 1 FROM orchestration_worker_attempts AS attempt
               JOIN orchestration_workers AS worker ON worker.id=attempt.worker_id
               WHERE attempt.child_conversation_id=?1 AND worker.parent_worker_id IS NOT NULL)",
            params![conversation_id],
            |r| r.get(0),
        )
        .map_err(db_error)?;
    if is_child {
        return Ok(());
    }
    let facts: Option<(String, String)> = connection
        .query_row(
            "SELECT COALESCE(NULLIF(TRIM(run.brief_snapshot),''), NULLIF(TRIM(conv.title),''), 'Loop'),
                    conv.harness_id
             FROM runs AS run JOIN conversations AS conv ON conv.id=?2
             WHERE run.id=?1",
            params![run_id, conversation_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(db_error)?;
    let Some((objective, harness_id)) = facts else {
        return Ok(());
    };
    connection
        .execute(
            "UPDATE runs SET thread_id=COALESCE(thread_id,?2) WHERE id=?1",
            params![run_id, thread_id],
        )
        .map_err(db_error)?;
    let task: String = objective.chars().take(MAX_TASK_BYTES).collect();
    let _ = upsert_root_worker(
        connection,
        run_id,
        &task,
        &harness_id,
        conversation_id,
        now_ms,
    )?;
    Ok(())
}

fn upsert_root_worker(
    connection: &rusqlite::Connection,
    run_id: &str,
    objective: &str,
    harness_id: &str,
    conversation_id: &str,
    now_ms: i64,
) -> Result<(String, i64), String> {
    let existing: Option<(String, i64, bool)> = connection
        .query_row(
            "SELECT worker.id,worker.current_generation,
                    EXISTS(SELECT 1 FROM orchestration_worker_attempts AS attempt
                           WHERE attempt.worker_id=worker.id
                             AND attempt.generation=worker.current_generation
                             AND attempt.state IN ('admitting','running'))
             FROM orchestration_workers AS worker
             WHERE worker.run_id=?1 AND worker.parent_worker_id IS NULL
               AND worker.role='orchestrator'",
            params![run_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(db_error)?;
    let (worker_id, generation) = match existing {
        Some((worker_id, generation, true)) => return Ok((worker_id, generation)),
        Some((worker_id, generation, false)) => {
            // A new generation is a new life: the turn phase and the gate that the last one
            // ended with (finishing, closed to children) must not carry over.
            let next = generation + 1;
            connection
                .execute(
                    "UPDATE orchestration_workers
                     SET current_generation=?2, state='active', status_state=NULL,
                         status_headline=NULL, status_updated_at_ms=NULL,
                         turn_phase='running', idle_reason=NULL, children_closed_at_ms=NULL,
                         updated_at_ms=?3
                     WHERE id=?1",
                    params![worker_id, next, now_ms],
                )
                .map_err(db_error)?;
            (worker_id, next)
        }
        None => {
            let worker_id = format!("control_{}", uuid::Uuid::new_v4());
            connection
                .execute(
                    "INSERT INTO orchestration_workers(
                       id,run_id,parent_worker_id,role,role_id,role_name,planner,
                       mutation_capability,title,task,state,current_generation,
                       created_at_ms,updated_at_ms,name,path
                     ) VALUES(?1,?2,NULL,'orchestrator','orchestrator','Orchestrator',0,
                              'read_only','Orchestrator',?3,'active',1,?4,?4,'root','/root')",
                    params![worker_id, run_id, objective, now_ms],
                )
                .map_err(db_error)?;
            (worker_id, 1)
        }
    };
    start_root_attempt(
        connection,
        &worker_id,
        generation,
        harness_id,
        conversation_id,
        now_ms,
    )?;
    Ok((worker_id, generation))
}
