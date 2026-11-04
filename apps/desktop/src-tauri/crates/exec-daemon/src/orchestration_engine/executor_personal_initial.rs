//! Personal initial prompts share native attachment admission with physical Stop.
use super::{ExecutorError, HarnessManagedExecutor};
use exec_domain::harness_host::runtime::{
    close_conversation_after_attachment, resume_admitted_session, send_admitted_conversation_text,
    HARNESS_CAPACITY_CODE,
};
use exec_domain::store::Store;

struct Scope {
    user: String,
    thread: String,
    worker: String,
    generation: i64,
    run: String,
    live: bool,
    closed_current: bool,
}

pub(super) fn validate_ready(
    ready: &exec_domain::harness_host::protocol::SessionReadyResult,
    conversation: &str,
    harness: &str,
) -> Result<(), ExecutorError> {
    if ready.binding.session_id != conversation || ready.binding.harness_id.0 != harness {
        return Err(ExecutorError::pre_start(
            "bind_failed",
            "The coding agent returned an invalid session.",
        ));
    }
    Ok(())
}

fn scope(store: &Store, cid: &str) -> Result<Option<Scope>, ExecutorError> {
    let db = store.lock_connection().map_err(storage)?;
    let mut statement = db.prepare(
        "SELECT child.user_id,child.thread_id,worker.id,attempt.generation,run.id,
           worker.current_generation=attempt.generation AND worker.state='active'
           AND worker.turn_phase<>'settling' AND attempt.state='running'
           AND worker.children_closed_at_ms IS NULL AND run.children_closed_at_ms IS NULL
           AND run.phase<>'settled' AND child.state NOT IN ('closed','failed')
           AND child.deleted_at IS NULL AND child.archived_at IS NULL
           AND parent.deleted_at IS NULL AND parent.archived_at IS NULL
           AND thread.state='active' AND thread.deleted_at IS NULL
           AND NOT EXISTS(SELECT 1 FROM orchestration_stop_operation_targets target
             JOIN orchestration_stop_operations operation ON operation.operation_id=target.operation_id
             WHERE target.worker_id=worker.id AND target.generation=attempt.generation
               AND operation.run_id=run.id AND operation.state IN ('pending','completed')),
           worker.current_generation=attempt.generation AND attempt.state='running'
           AND child.state='closed' AND child.deleted_at IS NULL AND child.archived_at IS NULL
         FROM conversations child
         JOIN orchestration_worker_attempts attempt ON attempt.child_conversation_id=child.id
         JOIN orchestration_workers worker ON worker.id=attempt.worker_id
         JOIN runs run ON run.id=worker.run_id AND run.user_id=child.user_id
         JOIN conversations parent ON parent.id=run.parent_conversation_id AND parent.user_id=run.user_id
         JOIN threads thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
         WHERE child.id=?1 AND child.thread_id=thread.id AND parent.thread_id=thread.id
           AND worker.parent_worker_id IS NOT NULL AND parent.purpose='personal'
           AND thread.kind='task' AND thread.repository_id IS NULL AND thread.branch='' AND thread.loop_id IS NULL
           AND run.trigger='chat' AND run.repository_id IS NULL AND run.loop_id IS NULL
         ORDER BY attempt.generation DESC LIMIT 1",
    ).map_err(|error| storage(error.to_string()))?;
    let found = statement
        .query_map([cid], |row| {
            Ok(Scope {
                user: row.get(0)?,
                thread: row.get(1)?,
                worker: row.get(2)?,
                generation: row.get(3)?,
                run: row.get(4)?,
                live: row.get(5)?,
                closed_current: row.get(6)?,
            })
        })
        .map_err(|error| storage(error.to_string()))?
        .next()
        .transpose();
    found.map_err(|error| storage(error.to_string()))
}

fn storage(message: String) -> ExecutorError {
    ExecutorError::non_retryable("initial_delivery_unavailable", message)
}
fn stopped() -> ExecutorError {
    ExecutorError::non_retryable("worker_stopped", "This work has stopped.")
}
fn check(store: &Store, cid: &str, expected: &Scope) -> Result<(), ExecutorError> {
    let current = scope(store, cid)?.ok_or_else(stopped)?;
    let same = current.worker == expected.worker
        && current.generation == expected.generation
        && current.run == expected.run
        && current.user == expected.user
        && current.thread == expected.thread;
    if same && current.live {
        Ok(())
    } else if same && current.closed_current {
        Err(ExecutorError::non_retryable(
            "worker_stop_owned",
            "This work has stopped.",
        ))
    } else {
        Err(stopped())
    }
}

impl HarnessManagedExecutor {
    fn compensate_initial_failure(
        &self,
        user: &str,
        cid: &str,
        attachment: &tokio::sync::OwnedMutexGuard<()>,
        error: ExecutorError,
    ) -> ExecutorError {
        if self
            .runtime
            .block_on(close_conversation_after_attachment(
                self.harness.clone(),
                user.into(),
                cid.into(),
                attachment,
            ))
            .is_ok()
        {
            error
        } else {
            ExecutorError::non_retryable(
                "startup_cleanup_pending",
                "Exec could not confirm that this work stopped. Try again.",
            )
        }
    }

    /// A durable native id exists but this Host epoch does not list the session.
    fn detached_native_session(&self, user: &str, cid: &str) -> bool {
        let has_native_id = self
            .store
            .conversation_binding(user, cid)
            .ok()
            .flatten()
            .is_some_and(|binding| binding.native_session_id.is_some());
        let connected = self
            .harness
            .current_session_ids(user)
            .is_ok_and(|ids| ids.iter().any(|id| id == cid));
        has_native_id && !connected
    }

    pub(super) fn personal_initial_delivery(
        &self,
        cid: &str,
        prompt: &str,
        now_ms: i64,
    ) -> Result<Option<()>, ExecutorError> {
        let Some(identity) = scope(&self.store, cid)? else {
            return Ok(None);
        };
        let delivered = (|| {
            let (attachment, admission) = self
                .runtime
                .block_on(self.harness.admit_initial_delivery(
                    &identity.user,
                    &identity.thread,
                    cid,
                ))
                .map_err(|error| storage(error.message))?;
            check(&self.store, cid, &identity)?;
            let detached = self.detached_native_session(&identity.user, cid);
            let user = self
                .ensure_native_session(cid, now_ms, true)
                .map_err(|error| {
                    // A full Host created nothing, so there is nothing to compensate.
                    if error.is_capacity_wait() {
                        return error;
                    }
                    self.compensate_initial_failure(&identity.user, cid, &attachment, error)
                })?;
            check(&self.store, cid, &identity).map_err(|error| {
                if error.code == "initial_delivery_unavailable" {
                    self.compensate_initial_failure(&identity.user, cid, &attachment, error)
                } else {
                    error
                }
            })?;
            if detached {
                // The durable native id has no live session: reattach under the
                // guards already held, before any prompt turn is recorded.
                self.runtime
                    .block_on(resume_admitted_session(
                        self.harness.clone(),
                        self.tasks.clone(),
                        user.clone(),
                        cid.into(),
                        &attachment,
                        &admission,
                    ))
                    .map_err(|error| {
                        if error.code == HARNESS_CAPACITY_CODE {
                            return ExecutorError::capacity_wait(error.message);
                        }
                        self.compensate_initial_failure(
                            &identity.user,
                            cid,
                            &attachment,
                            ExecutorError::non_retryable("prompt_delivery_failed", error.message),
                        )
                    })?;
                check(&self.store, cid, &identity)?;
            }
            let effort = self
                .efforts
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .get(cid)
                .cloned();
            self.runtime
                .block_on(send_admitted_conversation_text(
                    self.harness.clone(),
                    user,
                    cid.into(),
                    prompt.into(),
                    effort,
                    &admission,
                ))
                .map_err(|error| {
                    // A full Host refused without creating or resuming anything:
                    // repeat the same delivery later, keeping the chat open.
                    if error.code == HARNESS_CAPACITY_CODE {
                        return ExecutorError::capacity_wait(error.message);
                    }
                    self.compensate_initial_failure(
                        &identity.user,
                        cid,
                        &attachment,
                        ExecutorError::non_retryable("prompt_delivery_failed", error.message),
                    )
                })
        })();
        // A refused pre-create path must not retain an unused plaintext grant.
        self.tokens
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(cid);
        // Effort survives a capacity wait so the repeated delivery still honors it.
        if !delivered
            .as_ref()
            .is_err_and(ExecutorError::is_capacity_wait)
        {
            self.efforts
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .remove(cid);
        }
        delivered.map(|()| Some(()))
    }
}
