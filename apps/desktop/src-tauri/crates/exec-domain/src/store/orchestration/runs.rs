use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::{db_error, Store};
use super::admission_support::record_observation;
use super::run_read::read_run;
use super::types::{RunView, WorkerScope};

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

    /// Every worktree with something worth showing, keyed by thread id.
    pub fn active_orchestrations(
        &self,
        user_id: &str,
        now_ms: i64,
    ) -> Result<Vec<RunView>, String> {
        let guard = self.lock_connection()?;
        let mut statement = guard
            .prepare(
                "SELECT thread_id FROM orchestration_runs
                 WHERE user_id = ?1 AND state = 'active'
                 ORDER BY created_at_ms",
            )
            .map_err(db_error)?;
        let threads = statement
            .query_map(params![user_id], |row| row.get::<_, String>(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        drop(statement);
        let mut runs = Vec::with_capacity(threads.len());
        for thread_id in threads {
            if let Some(run) = read_run(&guard, user_id, &thread_id, now_ms)? {
                runs.push(run);
            }
        }
        Ok(runs)
    }

    /// The parent has read the result. The card returns to a normal leaf.
    pub fn acknowledge_run(
        &self,
        user_id: &str,
        run_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let guard = self.lock_connection()?;
        // Only when nothing is still running. Acknowledging live work would hide
        // a worker that still needs somebody.
        let changed = guard
            .execute(
                "UPDATE orchestration_runs
                 SET state = 'settled', acknowledged_at_ms = ?3, updated_at_ms = ?3
                 WHERE id = ?1 AND user_id = ?2 AND state = 'active'
                   AND NOT EXISTS (
                     SELECT 1 FROM orchestration_workers AS worker
                     JOIN orchestration_worker_attempts AS attempt
                       ON attempt.worker_id = worker.id
                     WHERE worker.run_id = ?1 AND attempt.state IN ('admitting', 'running')
                   )",
                params![run_id, user_id, now_ms],
            )
            .map_err(db_error)?;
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
                "SELECT 1 FROM orchestration_runs WHERE id = ?1 AND user_id = ?2",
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
                        attempt.interface_mode, attempt.terminal_slot_id, attempt.state
                 FROM orchestration_workers AS worker
                 JOIN orchestration_runs AS run ON run.id = worker.run_id
                 JOIN orchestration_worker_attempts AS attempt
                   ON attempt.worker_id = worker.id
                  AND attempt.generation = worker.current_generation
                 WHERE worker.id = ?1 AND run.user_id = ?2",
                params![worker_id, user_id],
                |row| {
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
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// Settle everything this process cannot possibly still own.
    ///
    /// Run once at startup, before any surface reads orchestration state. A
    /// worker whose Host process is gone is not running, and saying otherwise
    /// is how a person is left waiting on an agent that stopped hours ago. The
    /// worker's tab, transcript, and worktree changes are untouched: the parent
    /// still has to decide what to do about them.
    pub fn reconcile_orchestration_on_startup(&self, now_ms: i64) -> Result<usize, String> {
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let stranded: Vec<(String, i64, String)> = transaction
            .prepare(
                "SELECT worker_id, generation, state FROM orchestration_worker_attempts
                 WHERE state IN ('admitting', 'running')",
            )
            .map_err(db_error)?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        for (worker_id, generation, state) in &stranded {
            // An attempt that never bound could not have run at all; one that
            // was running may have written before the process ended.
            let reason = if state == "admitting" {
                "interrupted_before_start"
            } else {
                "app_restart"
            };
            transaction
                .execute(
                    "UPDATE orchestration_worker_attempts
                     SET state = 'stopped', failure_code = ?3, ended_at_ms = ?4
                     WHERE worker_id = ?1 AND generation = ?2",
                    params![worker_id, generation, reason, now_ms],
                )
                .map_err(db_error)?;
            transaction
                .execute(
                    "UPDATE orchestration_workers SET state = 'stopped', updated_at_ms = ?2
                     WHERE id = ?1 AND current_generation = ?3",
                    params![worker_id, now_ms, generation],
                )
                .map_err(db_error)?;
            record_observation(
                &transaction,
                worker_id,
                *generation,
                now_ms,
                "settled",
                None,
                Some(reason),
            )?;
        }
        // No process holds a lease across a restart. The fence counter is left
        // where it is, so a replacement can never reuse a stale holder's number.
        transaction
            .execute("DELETE FROM worktree_write_leases", [])
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(stranded.len())
    }
}
