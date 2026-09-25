use std::sync::Arc;

use uuid::Uuid;

use crate::cloud_api::orchestration::Role;
use crate::event_sink::EventSink;
use crate::harness_host::runtime::{send_conversation_text, HarnessHostRuntime};
use crate::reliability::ServiceError;
use crate::store::orchestration::{AdmissionLimits, AdmissionOutcome, InterfaceMode};
use crate::store::Store;
use crate::tasks::TaskService;

use super::artifacts::materialize_before_work;
use super::delegation::{WorkerDelegationIssuer, WorkerDelegationRequest};
use super::delegation_policy::production_may_delegate;
use super::events::notify_changed_with_sink;
use super::routes::{effective_skill_body, worker_opening_message};
use super::support::{blocking, now_ms, pre_start_failure_code, refusal_error, worker_unavailable};
use super::types::StartedWorker;

/// Retry a worker that has already stopped, on a chosen candidate position.
///
/// This is the parent-controlled recovery path. It is a new fenced attempt with
/// its own conversation and tab; the previous attempt's transcript is never
/// touched, and stale events from it are rejected on their generation.
#[allow(clippy::too_many_arguments)]
pub async fn retry_worker(
    events: &dyn EventSink,
    runtime: Arc<HarnessHostRuntime>,
    store: Arc<Store>,
    tasks: Arc<TaskService>,
    delegation_issuer: Option<Arc<dyn WorkerDelegationIssuer>>,
    user_id: String,
    worker_id: String,
    role: Role,
    limits: AdmissionLimits,
    skill_body: Option<String>,
    candidate_position: i64,
) -> Result<StartedWorker, ServiceError> {
    let scope_store = store.clone();
    let scope_user = user_id.clone();
    let scope_worker = worker_id.clone();
    let scope = blocking(move || scope_store.worker_scope(&scope_user, &scope_worker))
        .await?
        .ok_or_else(worker_unavailable)?;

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
    let admission = match retried {
        AdmissionOutcome::Admitted(admission) => admission,
        AdmissionOutcome::Refused(reason) => return Err(refusal_error(reason)),
    };

    let uses_builtin_worker_skill = scope.role == crate::store::orchestration::WorkerRole::Worker
        && skill_body
            .as_deref()
            .is_none_or(|body| body.trim().is_empty());
    let effective_skill = effective_skill_body(skill_body.as_deref(), scope.role);
    let materialized =
        materialize_before_work(events, &store, &user_id, &scope.thread_id, &admission).await?;
    let run_dir = materialized.run_dir;
    let worker_skill_on_disk = materialized.worker_skill_published && uses_builtin_worker_skill;

    let conversation_id = Uuid::new_v4().to_string();
    let delegation = match delegation_issuer
        .as_ref()
        .map(|issuer| {
            issuer.issue(WorkerDelegationRequest {
                user_id: user_id.clone(),
                worker_id: worker_id.clone(),
                generation: admission.generation,
                run_id: scope.run_id.clone(),
                run_dir: run_dir.clone(),
                thread_id: scope.thread_id.clone(),
                parent_conversation_id: scope.parent_conversation_id.clone(),
                conversation_id: Some(conversation_id.clone()),
                may_delegate: production_may_delegate(role.planner_capability),
            })
        })
        .transpose()
    {
        Ok(delegation) => delegation,
        Err(error) => {
            let settle_store = store.clone();
            let settle_worker = worker_id.clone();
            let generation = admission.generation;
            let _ = blocking(move || {
                settle_store.settle_worker_attempt(
                    &settle_worker,
                    generation,
                    "failed",
                    Some("delegation_unavailable"),
                    now_ms(),
                )
            })
            .await;
            notify_changed_with_sink(events, &scope.thread_id);
            return Err(error);
        }
    };
    let created = crate::harness_host::runtime::create_thread_conversation_with_id(
        runtime.clone(),
        tasks.clone(),
        user_id.clone(),
        scope.thread_id.clone(),
        candidate.harness_id.clone(),
        candidate.model_id.clone(),
        role.name.clone(),
        conversation_id,
        delegation,
        None,
    )
    .await;
    let ready = match created {
        Ok(ready) => ready,
        Err(error) => {
            if let Some(issuer) = &delegation_issuer {
                issuer.revoke(&worker_id, admission.generation);
            }
            let failure_code = pre_start_failure_code(&error);
            let settle_store = store.clone();
            let settle_worker = worker_id.clone();
            let generation = admission.generation;
            let _ = blocking(move || {
                settle_store.settle_worker_attempt(
                    &settle_worker,
                    generation,
                    "failed",
                    Some(failure_code),
                    now_ms(),
                )
            })
            .await;
            notify_changed_with_sink(events, &scope.thread_id);
            return Err(error);
        }
    };
    let conversation_id = ready.binding.session_id.clone();
    let bind_store = store.clone();
    let bind_worker = worker_id.clone();
    let bind_conversation = conversation_id.clone();
    let generation = admission.generation;
    blocking(move || {
        bind_store.bind_worker_attempt(
            &bind_worker,
            generation,
            Some(&bind_conversation),
            None,
            now_ms(),
        )
    })
    .await?;

    if let Err(error) = send_conversation_text(
        runtime.clone(),
        tasks.clone(),
        user_id.clone(),
        conversation_id.clone(),
        worker_opening_message(
            &role.instructions,
            (!worker_skill_on_disk).then_some(effective_skill.as_str()),
            &scope.task,
        ),
        candidate.model_effort.clone(),
    )
    .await
    {
        if let Some(issuer) = &delegation_issuer {
            issuer.revoke(&worker_id, generation);
        }
        let settle_store = store.clone();
        let settle_worker = worker_id.clone();
        let _ = blocking(move || {
            settle_store.settle_worker_attempt(
                &settle_worker,
                generation,
                "failed",
                Some("task_dispatch_failed"),
                now_ms(),
            )
        })
        .await;
        notify_changed_with_sink(events, &scope.thread_id);
        return Err(error);
    }

    notify_changed_with_sink(events, &scope.thread_id);
    Ok(StartedWorker {
        worker_id,
        run_id: scope.run_id,
        thread_id: scope.thread_id,
        conversation_id: Some(conversation_id),
        pty_id: None,
        harness_id: candidate.harness_id,
        model_id: candidate.model_id,
        model_effort: candidate.model_effort,
        title: role.name.clone(),
        role_name: role.name,
        tracking_key: None,
    })
}
