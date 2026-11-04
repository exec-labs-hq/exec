use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::{db_error, Store};
use super::admission_support::{count_active_workers, record_observation, worker_has_live_attempt};
use super::lease::{acquire_lease, lease_held};
use super::types::{
    Admission, AdmissionLimits, AdmissionOutcome, AdmissionRefusal, InterfaceMode,
    MutationCapability,
};

impl Store {
    /// Start one more attempt at a worker that already exists.
    ///
    /// A recovery is a new generation with its own session and its own tab, so
    /// the stopped attempt's transcript remains a truthful record of what that
    /// agent did. Nothing about the previous attempt is edited or reset.
    #[allow(clippy::too_many_arguments)]
    pub fn admit_retry(
        &self,
        user_id: &str,
        worker_id: &str,
        candidate_position: i64,
        interface_mode: InterfaceMode,
        harness_id: &str,
        model_id: Option<&str>,
        model_effort: Option<&str>,
        limits: AdmissionLimits,
        now_ms: i64,
    ) -> Result<AdmissionOutcome, String> {
        if interface_mode == InterfaceMode::External {
            return Err("An external coordinator cannot be launched as a child agent.".into());
        }
        let limits = limits.clamped();
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;

        if !limits.delegation_enabled {
            return Ok(AdmissionOutcome::Refused(
                AdmissionRefusal::DelegationDisabled,
            ));
        }

        let row: Option<(String, String, i64)> = transaction
            .query_row(
                "SELECT run.thread_id, worker.mutation_capability, worker.current_generation
                 FROM orchestration_workers AS worker
                 JOIN runs AS run ON run.id = worker.run_id
                 WHERE worker.id = ?1 AND run.user_id = ?2",
                params![worker_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((thread_id, capability, generation)) = row else {
            return Err("That worker is unavailable.".into());
        };
        let closed: bool = transaction
            .query_row(
                "SELECT (run.loop_id IS NOT NULL OR EXISTS(
                   SELECT 1 FROM conversations WHERE id=run.parent_conversation_id AND purpose='personal'))
                   AND (run.phase='settled' OR run.children_closed_at_ms IS NOT NULL)
                 FROM orchestration_workers AS worker JOIN runs AS run ON run.id=worker.run_id
                 WHERE worker.id=?1",
                params![worker_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if closed {
            return Ok(AdmissionOutcome::Refused(AdmissionRefusal::ParentClosed));
        }
        let mutating = MutationCapability::parse(&capability) == MutationCapability::Mutating;

        // A live attempt is not replaced. Stopping one is a separate, explicit
        // act, because replacing a running agent is how two of them end up
        // editing the same files.
        if worker_has_live_attempt(&transaction, worker_id)? {
            return Err("That worker is still running.".into());
        }

        let active = count_active_workers(&transaction, user_id)?;
        if active >= limits.max_active_workers {
            return Ok(AdmissionOutcome::Refused(AdmissionRefusal::WorkerLimit));
        }

        if mutating && lease_held(&transaction, &thread_id)? {
            return Ok(AdmissionOutcome::Refused(AdmissionRefusal::WriteLeaseHeld));
        }

        let next = generation + 1;
        transaction
            .execute(
                "INSERT INTO orchestration_worker_attempts(
                   worker_id, generation, candidate_position, interface_mode,
                   harness_id, model_id, model_effort, state, may_have_mutated
                 ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, 'admitting', 0)",
                params![
                    worker_id,
                    next,
                    candidate_position,
                    interface_mode.as_str(),
                    harness_id,
                    model_id,
                    model_effort,
                ],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE orchestration_workers
                 SET current_generation = ?2, state = 'starting', updated_at_ms = ?3
                 WHERE id = ?1",
                params![worker_id, next, now_ms],
            )
            .map_err(db_error)?;
        record_observation(
            &transaction,
            worker_id,
            next,
            now_ms,
            "admitted",
            None,
            None,
        )?;

        let lease_fence = if mutating {
            Some(acquire_lease(
                &transaction,
                &thread_id,
                worker_id,
                next,
                now_ms,
            )?)
        } else {
            None
        };

        let run_id: String = transaction
            .query_row(
                "SELECT run_id FROM orchestration_workers WHERE id = ?1",
                params![worker_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(AdmissionOutcome::Admitted(Admission {
            run_id,
            worker_id: worker_id.to_string(),
            generation: next,
            lease_fence,
        }))
    }
}
