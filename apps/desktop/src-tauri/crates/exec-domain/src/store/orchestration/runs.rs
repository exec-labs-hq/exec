use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::goals::enqueue_run_projection_by_id_in_transaction;
use super::super::{db_error, Store};
use super::run_read::read_run;
use super::types::{RunView, WorkerScope};
use super::WorkerRole;

impl Store {
    /// Everything the parent, the card, and the strip read, for one worktree.
    pub fn thread_orchestration(
        &self,
        user_id: &str,
        thread_id: &str,
        now_ms: i64,
    ) -> Result<Option<RunView>, String> {
        let guard = self.lock_connection()?;
        read_run(&guard, user_id, thread_id, now_ms)
    }

    /// Every active or non-settled run with parent conversation.
    pub fn active_orchestrations(
        &self,
        user_id: &str,
        now_ms: i64,
    ) -> Result<Vec<RunView>, String> {
        let guard = self.lock_connection()?;
        let mut statement = guard
            .prepare(
                "SELECT id, thread_id, parent_conversation_id, created_at_ms FROM runs
                 WHERE user_id = ?1 AND phase <> 'settled'
                   AND parent_conversation_id IS NOT NULL
                 ORDER BY created_at_ms ASC",
            )
            .map_err(db_error)?;
        let run_rows = statement
            .query_map(params![user_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        drop(statement);
        let mut runs = Vec::with_capacity(run_rows.len());
        for (run_id, thread_id, parent_conversation_id, created_at_ms) in run_rows {
            let queued = super::run_read::read_queued_workers(&guard, user_id, &thread_id)?;
            let run = super::run_read::read_run_details(
                &guard,
                run_id,
                thread_id,
                parent_conversation_id,
                created_at_ms,
                queued,
                now_ms,
            )?;
            runs.push(run);
        }
        Ok(runs)
    }

    /// The parent has read the result. The card returns to a normal leaf.
    /// Whether this run is owned by this person.
    ///
    /// Ownership is rechecked at every boundary that acts on a run rather
    /// than inferred from having its id: an id is not a capability.
    pub fn run_belongs_to(&self, user_id: &str, run_id: &str) -> Result<bool, String> {
        let found: Option<i64> = self
            .lock_connection()?
            .query_row(
                "SELECT 1 FROM runs WHERE id = ?1 AND user_id = ?2",
                params![run_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        Ok(found.is_some())
    }

    pub fn acknowledge_run(
        &self,
        user_id: &str,
        run_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        // Only when nothing is still running. Acknowledging live work would hide
        // a worker that still needs somebody.
        let changed = transaction
            .execute(
                "UPDATE runs
                 SET phase = 'settled',
                     outcome = CASE
                       WHEN EXISTS (
                         SELECT 1 FROM orchestration_workers AS worker
                         JOIN orchestration_worker_attempts AS attempt
                           ON attempt.worker_id = worker.id
                          AND attempt.generation = worker.current_generation
                         WHERE worker.run_id = runs.id AND attempt.state = 'failed'
                       ) THEN 'failed'
                       WHEN EXISTS (
                         SELECT 1 FROM orchestration_workers AS worker
                         JOIN orchestration_worker_attempts AS attempt
                           ON attempt.worker_id = worker.id
                          AND attempt.generation = worker.current_generation
                         WHERE worker.run_id = runs.id AND attempt.state = 'stopped'
                       ) THEN 'stopped'
                       WHEN EXISTS (
                         SELECT 1 FROM orchestration_workers AS worker
                         JOIN orchestration_worker_attempts AS attempt
                           ON attempt.worker_id = worker.id
                          AND attempt.generation = worker.current_generation
                         WHERE worker.run_id = runs.id AND attempt.state = 'succeeded'
                       ) THEN 'succeeded'
                       ELSE 'stopped'
                     END,
                     acknowledged_at_ms = ?3,
                     ended_at_ms = ?3,
                     version = version + 1,
                     updated_at_ms = ?3
                 WHERE id = ?1 AND user_id = ?2 AND phase <> 'settled'
                   AND NOT EXISTS (
                     SELECT 1 FROM orchestration_workers AS worker
                     JOIN orchestration_worker_attempts AS attempt
                       ON attempt.worker_id = worker.id
                     WHERE worker.run_id = ?1 AND attempt.state IN ('admitting', 'running')
                       AND NOT (worker.parent_worker_id IS NULL AND worker.role = 'orchestrator')
                   )",
                params![run_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        if changed > 0 {
            enqueue_run_projection_by_id_in_transaction(&transaction, user_id, run_id, now_ms)?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(changed > 0)
    }

    /// Record that a plan was confirmed, or that this work does not need one.
    #[allow(clippy::too_many_arguments)]
    pub fn record_plan_decision(
        &self,
        user_id: &str,
        run_id: &str,
        plan_id: Option<&str>,
        decision: &str,
        decided_by: &str,
        skip_reason: Option<&str>,
        now_ms: i64,
    ) -> Result<(), String> {
        let guard = self.lock_connection()?;
        let owned: Option<i64> = guard
            .query_row(
                "SELECT 1 FROM runs WHERE id = ?1 AND user_id = ?2",
                params![run_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if owned.is_none() {
            return Err("That work is unavailable.".into());
        }
        guard
            .execute(
                "INSERT INTO orchestration_plan_decisions(
                   run_id, plan_id, decision, decided_by, decided_at_ms, skip_reason
                 ) VALUES(?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(run_id) DO UPDATE SET
                   plan_id = excluded.plan_id,
                   decision = excluded.decision,
                   decided_by = excluded.decided_by,
                   decided_at_ms = excluded.decided_at_ms,
                   skip_reason = excluded.skip_reason",
                params![run_id, plan_id, decision, decided_by, now_ms, skip_reason],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Where a worker lives, for the guards every command runs before acting.
    pub fn worker_scope(
        &self,
        user_id: &str,
        worker_id: &str,
    ) -> Result<Option<WorkerScope>, String> {
        let guard = self.lock_connection()?;
        guard
            .query_row(
                "SELECT worker.run_id, run.thread_id, run.parent_conversation_id,
                         worker.role_id, worker.current_generation, worker.task,
                        attempt.child_conversation_id,
                        attempt.interface_mode, attempt.terminal_slot_id, attempt.state,
                        worker.parent_worker_id, worker.role,
                        attempt.model_effort
                 FROM orchestration_workers AS worker
                 JOIN runs AS run ON run.id = worker.run_id
                 JOIN orchestration_worker_attempts AS attempt
                   ON attempt.worker_id = worker.id
                  AND attempt.generation = worker.current_generation
                 WHERE worker.id = ?1 AND run.user_id = ?2",
                params![worker_id, user_id],
                |row| {
                    let role: String = row.get(11)?;
                    let role = WorkerRole::parse(&role).ok_or_else(|| {
                        rusqlite::Error::InvalidColumnType(
                            11,
                            "role".to_string(),
                            rusqlite::types::Type::Text,
                        )
                    })?;
                    Ok(WorkerScope {
                        run_id: row.get(0)?,
                        thread_id: row.get(1)?,
                        parent_conversation_id: row.get(2)?,
                        role_id: row.get(3)?,
                        generation: row.get(4)?,
                        task: row.get(5)?,
                        conversation_id: row.get(6)?,
                        interface_mode: row.get(7)?,
                        terminal_slot_id: row.get(8)?,
                        attempt_state: row.get(9)?,
                        parent_worker_id: row.get(10)?,
                        role,
                        model_effort: row.get(12)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }
}
