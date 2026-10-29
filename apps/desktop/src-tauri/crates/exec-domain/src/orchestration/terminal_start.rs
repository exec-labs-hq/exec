use std::sync::Arc;

use crate::cloud_api::orchestration::Role;
use crate::execution_context::AppContext;
use crate::pty::{spawn_supervised_worker, PtyManager};
use crate::reliability::ServiceError;
use crate::store::orchestration::{
    Admission, AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode,
};
use crate::store::Store;
use crate::terminal_agents::TerminalAgentService;
use crate::SubscriberId;

use super::events::notify_changed_with_sink;
use super::routes::{role_mutation, terminal_route, worker_opening_message};
use super::support::{blocking, now_ms, pre_start_failure_code, refusal_error};
use super::terminal::launch_prompt;
use super::types::{StartedWorker, TerminalWorkerStart};

/// Start one terminal worker: admit it, launch a supervised PTY, and fall
/// through the role's ordered Terminal candidates if an earlier one cannot
/// start.
///
/// The worker is not a conversation; it is an app-owned agent process in the shared worktree, whose
/// phase is derived from the durable facts its supervisor writes from real
/// output and a real exit. The attempt is bound to its PTY before the process
/// is spawned, so every supervised write lands on a running attempt.
#[allow(clippy::too_many_arguments)]
pub async fn start_terminal_worker(
    context: Arc<AppContext>,
    store: Arc<Store>,
    manager: Arc<PtyManager>,
    agents: Arc<TerminalAgentService>,
    role: Role,
    limits: AdmissionLimits,
    owner: SubscriberId,
    request: TerminalWorkerStart,
) -> Result<StartedWorker, ServiceError> {
    let TerminalWorkerStart {
        user_id,
        thread_id,
        parent_conversation_id,
        task,
        title,
        from_position,
        delegation_receipt_id,
        tree_placement,
    } = request;
    let route = terminal_route(&role, from_position);
    if route.is_empty() {
        return Err(ServiceError::new(
            "no_eligible_agent",
            "This role has no terminal agent Exec can run right now.",
            false,
        ));
    }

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
        let candidate_position = first.position;
        let task = task.clone();
        let title = title.clone();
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
                interface_mode: InterfaceMode::Terminal,
                harness_id: &harness_id,
                model_id: None,
                model_effort: None,
                title: &title,
                task: &task,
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
        AdmissionOutcome::Refused(reason) => return Err(refusal_error(reason)),
    };

    // The task is delivered on the command line where the vendor documents an
    // interactive prompt form. An agent without one falls through as a pre-start
    // failure rather than launching without its task.
    let prompt = launch_prompt(&worker_opening_message(&role.instructions, &task));

    let mut current: Option<Admission> = Some(admission);
    let mut index = 0usize;
    loop {
        let admission = current.take().expect("an admission to attempt");
        let candidate = &route[index];
        let generation = admission.generation;
        let pty_id = format!("worker-{}-g{}", admission.worker_id, generation);
        // Bind before spawn: the supervisor starts reading the instant the
        // process is live, and its writes must find a running attempt.
        let bind_store = store.clone();
        let bind_worker = admission.worker_id.clone();
        let bind_slot = pty_id.clone();
        blocking(move || {
            bind_store.bind_worker_attempt(
                &bind_worker,
                generation,
                None,
                Some(&bind_slot),
                now_ms(),
            )
        })
        .await?;

        let spawn = {
            let context = context.clone();
            let manager = manager.clone();
            let store = store.clone();
            let agents = agents.clone();
            let user_id = user_id.clone();
            let thread_id = thread_id.clone();
            let pty_id = pty_id.clone();
            let harness_id = candidate.harness_id.clone();
            let prompt = prompt.clone();
            let worker_id = admission.worker_id.clone();
            let owner = owner.clone();
            tokio::task::spawn_blocking(move || {
                spawn_supervised_worker(
                    &context, &manager, store, &agents, user_id, thread_id, pty_id, harness_id,
                    prompt, worker_id, generation, owner,
                )
            })
            .await
            .map_err(|_| ServiceError::internal())?
        };

        match spawn {
            Ok(()) => {
                notify_changed_with_sink(context.events().as_ref(), &thread_id);
                return Ok(StartedWorker {
                    worker_id: admission.worker_id,
                    run_id: admission.run_id,
                    thread_id,
                    conversation_id: None,
                    pty_id: Some(pty_id),
                    harness_id: candidate.harness_id.clone(),
                    model_id: None,
                    model_effort: None,
                    title,
                    role_name: role.name.clone(),
                });
            }
            Err(error) => {
                // The process never started, so the worktree is untouched and the
                // next terminal candidate is a safe automatic fallback.
                let failure_code = pre_start_failure_code(&error);
                let settle_store = store.clone();
                let settle_worker = admission.worker_id.clone();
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
                    notify_changed_with_sink(context.events().as_ref(), &thread_id);
                    return Err(error);
                }
                let next = &route[index];
                let retry_store = store.clone();
                let retry_user = user_id.clone();
                let retry_worker = admission.worker_id.clone();
                let retry_harness = next.harness_id.clone();
                let retry_position = next.position;
                let retried = blocking(move || {
                    retry_store.admit_retry(
                        &retry_user,
                        &retry_worker,
                        retry_position,
                        InterfaceMode::Terminal,
                        &retry_harness,
                        None,
                        None,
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
                        notify_changed_with_sink(context.events().as_ref(), &thread_id);
                        return Err(refusal_error(reason));
                    }
                }
            }
        }
    }
}
