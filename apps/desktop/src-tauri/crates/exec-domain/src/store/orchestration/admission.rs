use rusqlite::{params, Connection, TransactionBehavior};

use super::super::{db_error, Store};
use super::admission_support::{
    acquire_lease, count_active_mutation_workers, count_active_workers,
    count_active_workers_in_run, ensure_active_run, insert_attempt, lease_held,
    parent_plan_decided, record_observation,
};
use super::receipts::mark_receipt_started;
use super::types::{
    Admission, AdmissionOutcome, AdmissionRefusal, AdmitWorker, MutationCapability,
    MACHINE_ACTIVE_WORKERS_CEILING, MAX_TASK_BYTES,
};
use super::worker_view::truncate_title;

fn task_thread_requires_repository(
    connection: &Connection,
    user_id: &str,
    thread_id: &str,
    parent_conversation_id: &str,
) -> Result<bool, String> {
    let is_task_thread: i64 = connection
        .query_row(
            "SELECT EXISTS(
               SELECT 1
               FROM threads AS thread
               JOIN conversations AS parent
                 ON parent.id = ?1
                AND parent.thread_id = thread.id
                AND parent.user_id = thread.user_id
                AND parent.deleted_at IS NULL
               WHERE thread.id = ?2 AND thread.user_id = ?3 AND thread.kind = 'task'
             )",
            params![parent_conversation_id, thread_id, user_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    Ok(is_task_thread != 0)
}

impl Store {
    /// Returns whether this owned parent belongs to a task thread, which
    /// cannot host a Goal because it has no repository worktree.
    pub fn task_thread_requires_repository(
        &self,
        user_id: &str,
        thread_id: &str,
        parent_conversation_id: &str,
    ) -> Result<bool, String> {
        let connection = self.lock_connection()?;
        task_thread_requires_repository(&connection, user_id, thread_id, parent_conversation_id)
    }

    /// Admit one worker, or say exactly why not.
    ///
    /// Everything this decides is decided here, together, inside one immediate
    /// transaction: the delegation switch, the worker limit, the mutation
    /// limit, the plan decision, and the write lease. No process is started and
    /// no filesystem is touched - the caller does that afterwards, and comes
    /// back to bind or to settle.
    pub fn admit_worker(&self, request: &AdmitWorker<'_>) -> Result<AdmissionOutcome, String> {
        if request.task.trim().is_empty() || request.task.len() > MAX_TASK_BYTES {
            return Err("That task cannot be delegated as one message.".into());
        }
        let limits = request.limits.clamped();
        let title = truncate_title(request.title);
        let mutating = request.mutation_capability == MutationCapability::Mutating;

        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;

        // A Goal owns durable files in a repository worktree. A task thread
        // has no repository by design, so reject it before creating any state.
        // Joining the parent preserves the existing parent-scope validation.
        if task_thread_requires_repository(
            &transaction,
            request.user_id,
            request.thread_id,
            request.parent_conversation_id,
        )? {
            return Ok(AdmissionOutcome::Refused(
                AdmissionRefusal::GoalRequiresRepository,
            ));
        }

        if !limits.delegation_enabled {
            return Ok(AdmissionOutcome::Refused(
                AdmissionRefusal::DelegationDisabled,
            ));
        }

        // Two independent bounds, checked in order of what they protect.
        //
        // The machine bound protects the computer: every run on it together
        // may not exceed what the hardware can actually carry. The run bound
        // protects the work: it is the user's setting, applied per run so one
        // long migration cannot starve the interactive chats beside it.
        let active_on_machine = count_active_workers(&transaction, request.user_id)?;
        if active_on_machine >= MACHINE_ACTIVE_WORKERS_CEILING {
            return Ok(AdmissionOutcome::Refused(AdmissionRefusal::WorkerLimit));
        }

        let active_in_run =
            count_active_workers_in_run(&transaction, request.user_id, request.thread_id)?;
        if active_in_run >= limits.max_active_workers {
            return Ok(AdmissionOutcome::Refused(AdmissionRefusal::WorkerLimit));
        }

        if mutating {
            let mutating_active =
                count_active_mutation_workers(&transaction, request.user_id, request.thread_id)?;
            if mutating_active >= limits.max_active_mutation_workers {
                return Ok(AdmissionOutcome::Refused(AdmissionRefusal::MutationLimit));
            }
            if lease_held(&transaction, request.thread_id)? {
                return Ok(AdmissionOutcome::Refused(AdmissionRefusal::WriteLeaseHeld));
            }
        }

        // This policy must run before Goal creation. A rejected implementation
        // request is not durable work and therefore cannot create a board card.
        if mutating
            && !request.planner_capability
            && !parent_plan_decided(
                &transaction,
                request.user_id,
                request.thread_id,
                request.parent_conversation_id,
            )?
        {
            return Ok(AdmissionOutcome::Refused(
                AdmissionRefusal::PlanDecisionRequired,
            ));
        }

        let run = ensure_active_run(
            &transaction,
            request.user_id,
            request.thread_id,
            request.parent_conversation_id,
            request.task,
            request.now_ms,
        )?;

        let worker_id = format!("worker_{}", uuid::Uuid::new_v4());
        transaction
            .execute(
                "INSERT INTO orchestration_workers(
                   id, run_id, role_id, role_name, planner, mutation_capability,
                   title, task, state, current_generation, exec_task_id,
                   created_at_ms, updated_at_ms
                 ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'starting', 1, ?9, ?10, ?10)",
                params![
                    worker_id,
                    run.id,
                    request.role_id,
                    request.role_name,
                    i64::from(request.planner_capability),
                    request.mutation_capability.as_str(),
                    title,
                    request.task,
                    request.exec_task_id,
                    request.now_ms,
                ],
            )
            .map_err(db_error)?;
        insert_attempt(&transaction, &worker_id, 1, request)?;
        record_observation(
            &transaction,
            &worker_id,
            1,
            request.now_ms,
            "admitted",
            None,
            None,
        )?;

        let lease_fence = if mutating {
            Some(acquire_lease(
                &transaction,
                request.thread_id,
                &worker_id,
                1,
                request.interface_mode,
                request.now_ms,
            )?)
        } else {
            None
        };

        if let Some(receipt_id) = request.delegation_receipt_id {
            mark_receipt_started(
                &transaction,
                receipt_id,
                request.user_id,
                &run.id,
                &worker_id,
                request.now_ms,
            )?;
        }

        transaction.commit().map_err(db_error)?;
        Ok(AdmissionOutcome::Admitted(Admission {
            run_id: run.id,
            worker_id,
            generation: 1,
            lease_fence,
            tracking_key: run.tracking_key,
        }))
    }
}
