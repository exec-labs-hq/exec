use std::sync::Arc;

use crate::cloud_api::orchestration::Role;
use crate::event_sink::EventSink;
use crate::reliability::ServiceError;
use crate::store::orchestration::{AdmissionLimits, AdmissionOutcome, InterfaceMode};
use crate::store::Store;

use super::events::notify_changed_with_sink;
use super::service::OrchestrationService;
use super::support::{blocking, now_ms, refusal_error, worker_unavailable};
use super::types::StartedWorker;

/// Retry a worker that has already stopped, on a chosen candidate position.
///
/// This is the parent-controlled recovery path. It is a new fenced attempt with
/// its own conversation and tab; the previous attempt's transcript is never
/// touched, and stale events from it are rejected on their generation.
#[allow(clippy::too_many_arguments)]
pub async fn retry_worker(
    events: &dyn EventSink,
    service: &OrchestrationService,
    store: Arc<Store>,
    user_id: String,
    worker_id: String,
    role: Role,
    limits: AdmissionLimits,
    candidate_position: i64,
) -> Result<StartedWorker, ServiceError> {
    let scope_store = store.clone();
    let scope_user = user_id.clone();
    let scope_worker = worker_id.clone();
    let (scope, snapshot_role) = blocking(move || {
        let scope = scope_store.worker_scope(&scope_user, &scope_worker)?;
        let snapshot_role = scope_store.worker_snapshot_role(&scope_worker)?;
        Ok((scope, snapshot_role))
    })
    .await?;
    let scope = scope.ok_or_else(worker_unavailable)?;
    let role = snapshot_role.unwrap_or(role);

    let candidate = role
        .candidates
        .iter()
        .filter(|candidate| candidate.interface_mode == "managed")
        .find(|candidate| candidate.position == candidate_position)
        .cloned()
        .ok_or_else(|| {
            ServiceError::new(
                "candidate_unavailable",
                "That coding agent is not part of this role.",
                false,
            )
        })?;

    let admit_store = store.clone();
    let admit_user = user_id.clone();
    let admit_worker = worker_id.clone();
    let admit_harness = candidate.harness_id.clone();
    let admit_model = candidate.model_id.clone();
    let admit_effort = candidate.model_effort.clone();
    let retried = blocking(move || {
        admit_store.admit_retry(
            &admit_user,
            &admit_worker,
            candidate_position,
            InterfaceMode::Managed,
            &admit_harness,
            admit_model.as_deref(),
            admit_effort.as_deref(),
            limits,
            now_ms(),
        )
    })
    .await?;
    match retried {
        AdmissionOutcome::Admitted(_) => {}
        AdmissionOutcome::Refused(reason) => return Err(refusal_error(reason)),
    };

    // The engine binds the generation and issues its attenuated capability before
    // creating the native session. Normal chat creation cannot preserve that order.
    service.wake_engine();

    notify_changed_with_sink(events, &scope.thread_id);
    Ok(StartedWorker {
        worker_id,
        run_id: scope.run_id,
        thread_id: scope.thread_id,
        conversation_id: None,
        pty_id: None,
        harness_id: candidate.harness_id,
        model_id: candidate.model_id,
        model_effort: candidate.model_effort,
        title: crate::store::conversations::derive_conversation_title(&scope.task)
            .unwrap_or_else(|| role.name.clone()),
        role_name: role.name,
    })
}

#[cfg(test)]
#[path = "retry_tests.rs"]
mod tests;
