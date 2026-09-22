use std::sync::Arc;

use uuid::Uuid;

use crate::cloud_api::orchestration::Role;
use crate::event_sink::EventSink;
use crate::harness_host::runtime::{send_conversation_text, HarnessHostRuntime};
use crate::reliability::ServiceError;
use crate::store::orchestration::{
    Admission, AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, WorkerRole,
};
use crate::store::Store;
use crate::tasks::TaskService;

use super::artifacts::materialize_before_work;
use super::delegation::{WorkerDelegationIssuer, WorkerDelegationRequest};
use super::delegation_policy::production_may_delegate;
use super::events::notify_changed_with_sink;
use super::routes::{effective_skill_body, managed_route, role_mutation, worker_opening_message};
use super::support::{blocking, now_ms, pre_start_failure_code, refusal_error};
use super::types::{StartedWorker, WorkerStartRequest};

/// Start one worker: admit it, create its conversation, send its task, and fall
/// through the role's ordered Managed candidates if an earlier one cannot start.
///
/// A failure before the conversation exists is safe to retry automatically,
/// because nothing could have touched the worktree yet. Once the conversation
/// is created and bound, this stops falling through: from that point a failure
/// is the parent's decision, exactly as the shared-worktree rule requires.
#[allow(clippy::too_many_arguments)]
pub async fn start_worker(
    events: &dyn EventSink,
    runtime: Arc<HarnessHostRuntime>,
    store: Arc<Store>,
    tasks: Arc<TaskService>,
    delegation_issuer: Option<Arc<dyn WorkerDelegationIssuer>>,
    role: Role,
    limits: AdmissionLimits,
    skill_body: Option<String>,
    request: WorkerStartRequest,
) -> Result<StartedWorker, ServiceError> {
    let WorkerStartRequest {
        user_id,
        thread_id,
        parent_conversation_id,
        task,
        title,
        exec_task_id,
        from_position,
        delegation_receipt_id,
        tree_placement,
    } = request;
    // Resolve the protocol the worker will receive before the admit closure
    // consumes the tree placement. A worker without this never reports back.
    let tree_role = tree_placement
        .as_ref()
        .map(|placement| placement.role)
        .unwrap_or(WorkerRole::Worker);
    let uses_builtin_worker_skill = tree_role == WorkerRole::Worker
        && skill_body
            .as_deref()
            .is_none_or(|body| body.trim().is_empty());
    let effective_skill = effective_skill_body(skill_body.as_deref(), tree_role);
    let route = managed_route(&role, from_position);
    if route.is_empty() {
        return Err(ServiceError::new(
            "no_eligible_agent",
            "This role has no coding agent Exec can run right now.",
            false,
        ));
    }

    // Admit the first candidate. The worker and its first attempt are created
    // here, inside one transaction, with capacity, the mutation limit, the plan
    // decision, and the write lease all decided together.
    let first = &route[0];
    let admit_store = store.clone();
    let admit = {
        let user_id = user_id.clone();
        let thread_id = thread_id.clone();
        let parent_conversation_id = parent_conversation_id.clone();
        let role_id = role.id.clone();
        let role_name = role.name.clone();
        let mutation = role_mutation(&role);
        let planner = role.planner_capability;
        let harness_id = first.harness_id.clone();
        let model_id = first.model_id.clone();
        let model_effort = first.model_effort.clone();
        let candidate_position = first.position;
        let task = task.clone();
        let title = title.clone();
        let exec_task_id = exec_task_id.clone();
        let delegation_receipt_id = delegation_receipt_id.clone();
        blocking(move || {
            let request = AdmitWorker {
                user_id: &user_id,
                thread_id: &thread_id,
                parent_conversation_id: &parent_conversation_id,
                role_id: &role_id,
                role_name: &role_name,
                mutation_capability: mutation,
                planner_capability: planner,
                candidate_position,
                interface_mode: InterfaceMode::Managed,
                harness_id: &harness_id,
                model_id: model_id.as_deref(),
                model_effort: model_effort.as_deref(),
                title: &title,
                task: &task,
                exec_task_id: exec_task_id.as_deref(),
                delegation_receipt_id: delegation_receipt_id.as_deref(),
                limits,
                now_ms: now_ms(),
            };
            match tree_placement {
                Some(placement) => admit_store.admit_worker_under_parent(
                    &request,
                    &placement.parent_worker_id,
                    placement.role,
                ),
                None => admit_store.admit_worker(&request),
            }
        })
        .await?
    };
    let admission = match admit {
        AdmissionOutcome::Admitted(admission) => admission,
        AdmissionOutcome::Refused(reason) => {
            return Err(refusal_error(reason));
        }
    };
    // Keep the one-time Goal key across a candidate fallback. A fallback is
    // still the original delegation, not a second opportunity to announce it.
    let tracking_key = admission.tracking_key.clone();

    let materialized =
        materialize_before_work(events, &store, &user_id, &thread_id, &admission).await?;
    let run_dir = materialized.run_dir;
    let worker_skill_on_disk = materialized.worker_skill_published && uses_builtin_worker_skill;

    // From here, connect the session and, on failure before it is bound, fall
    // through the remaining candidates as new fenced attempts.
    let mut current: Option<Admission> = Some(admission);
    let mut index = 0usize;
    loop {
        let admission = current.take().expect("an admission to attempt");
        let candidate = &route[index];
        let conversation_id = Uuid::new_v4().to_string();
        let delegation = match delegation_issuer
            .as_ref()
            .map(|issuer| {
                issuer.issue(WorkerDelegationRequest {
                    user_id: user_id.clone(),
                    worker_id: admission.worker_id.clone(),
                    generation: admission.generation,
                    run_id: admission.run_id.clone(),
                    run_dir: run_dir.clone(),
                    thread_id: thread_id.clone(),
                    parent_conversation_id: parent_conversation_id.clone(),
                    conversation_id: Some(conversation_id.clone()),
                    may_delegate: production_may_delegate(role.planner_capability),
                })
            })
            .transpose()
        {
            Ok(delegation) => delegation,
            Err(error) => {
                let settle_store = store.clone();
                let settle_worker = admission.worker_id.clone();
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
                notify_changed_with_sink(events, &thread_id);
                return Err(error);
            }
        };
        let created = crate::harness_host::runtime::create_thread_conversation_with_id(
            runtime.clone(),
            tasks.clone(),
            user_id.clone(),
            thread_id.clone(),
            candidate.harness_id.clone(),
            candidate.model_id.clone(),
            title.clone(),
            conversation_id,
            delegation,
        )
        .await;

        match created {
            Ok(ready) => {
                let conversation_id = ready.binding.session_id.clone();
                let bind_store = store.clone();
                let bind_worker = admission.worker_id.clone();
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

                // Deliver the role and the task. A send failure here is settled
                // as failed rather than fallen through: the conversation now
                // exists and a fresh attempt would strand it.
                if let Err(error) = send_conversation_text(
                    runtime.clone(),
                    tasks.clone(),
                    user_id.clone(),
                    conversation_id.clone(),
                    worker_opening_message(
                        &role.instructions,
                        (!worker_skill_on_disk).then_some(effective_skill.as_str()),
                        &task,
                    ),
                    candidate.model_effort.clone(),
                )
                .await
                {
                    if let Some(issuer) = &delegation_issuer {
                        issuer.revoke(&admission.worker_id, generation);
                    }
                    let settle_store = store.clone();
                    let settle_worker = admission.worker_id.clone();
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
                    notify_changed_with_sink(events, &thread_id);
                    return Err(error);
                }

                notify_changed_with_sink(events, &thread_id);
                return Ok(StartedWorker {
                    worker_id: admission.worker_id,
                    run_id: admission.run_id,
                    thread_id,
                    conversation_id: Some(conversation_id),
                    pty_id: None,
                    harness_id: candidate.harness_id.clone(),
                    model_id: candidate.model_id.clone(),
                    model_effort: candidate.model_effort.clone(),
                    title,
                    role_name: role.name.clone(),
                    tracking_key,
                });
            }
            Err(error) => {
                // The candidate could not start. Nothing was bound, so the
                // worktree is untouched and the next candidate is a safe,
                // automatic fallback.
                let failure_code = pre_start_failure_code(&error);
                if let Some(issuer) = &delegation_issuer {
                    issuer.revoke(&admission.worker_id, admission.generation);
                }
                let settle_store = store.clone();
                let settle_worker = admission.worker_id.clone();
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

                index += 1;
                if index >= route.len() {
                    notify_changed_with_sink(events, &thread_id);
                    return Err(error);
                }
                let next = &route[index];
                let retry_store = store.clone();
                let retry_user = user_id.clone();
                let retry_worker = admission.worker_id.clone();
                let retry_harness = next.harness_id.clone();
                let retry_model = next.model_id.clone();
                let retry_effort = next.model_effort.clone();
                let retry_position = next.position;
                let retried = blocking(move || {
                    retry_store.admit_retry(
                        &retry_user,
                        &retry_worker,
                        retry_position,
                        InterfaceMode::Managed,
                        &retry_harness,
                        retry_model.as_deref(),
                        retry_effort.as_deref(),
                        limits,
                        now_ms(),
                    )
                })
                .await?;
                match retried {
                    AdmissionOutcome::Admitted(next_admission) => {
                        current = Some(next_admission);
                        continue;
                    }
                    AdmissionOutcome::Refused(reason) => {
                        notify_changed_with_sink(events, &thread_id);
                        return Err(refusal_error(reason));
                    }
                }
            }
        }
    }
}
