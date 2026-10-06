//! Durable conversation creation and delegated text dispatch.

use super::*;
use crate::harness_host::protocol::{
    PlanningEnvironment, WorkerDelegationEnvironment, WorkerDelegationIdentity,
};
use crate::orchestration::delegation::WorkerDelegationEnvironment as DomainDelegationEnvironment;
use crate::orchestration::skills::publish_planner_guide;
use crate::store::mcp_capabilities::CapabilityGrant;
use crate::store::orchestration::ControlRunRequest;

/// Carry the delegation values across the Harness Host seam unchanged.
///
/// Worker identity travels with the capability so the pack can address the
/// chat by the role it actually holds.
pub(crate) fn delegation_for_host(
    environment: DomainDelegationEnvironment,
) -> WorkerDelegationEnvironment {
    WorkerDelegationEnvironment {
        capability: environment.capability,
        daemon_endpoint: environment.daemon_endpoint,
        execctl_directory: environment.execctl_directory,
        run_dir: environment.run_dir,
        run_id: environment.run_id,
        worker_id: environment.worker_id,
        generation: environment.generation,
        worker: environment.worker.map(|worker| WorkerDelegationIdentity {
            worker_id: worker.worker_id,
            generation: worker.generation,
        }),
    }
}

/// Bind a daemon-issued root capability to the durable control root.
///
/// Child identities are already allocated at admission and pass through
/// unchanged. A root has no child `worker` metadata, so session create and
/// resume allocate or recover its stable run row here before a process sees
/// the capability.
pub(crate) async fn attach_control_run_identity(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    thread_id: &str,
    conversation_id: &str,
    objective: &str,
    mut environment: DomainDelegationEnvironment,
) -> Result<DomainDelegationEnvironment, ServiceError> {
    if environment.worker.is_some() {
        return Ok(environment);
    }
    let supplied = [
        environment.run_dir.is_some(),
        environment.run_id.is_some(),
        environment.worker_id.is_some(),
        environment.generation.is_some(),
    ];
    // A daemon wake may already have recovered this root's exact durable
    // identity. It is complete as a tuple and therefore safe to pass through;
    // only a partial tuple could mix a capability with another worker's path.
    if supplied.iter().all(|present| *present) {
        return Ok(environment);
    }
    if supplied.iter().any(|present| *present) {
        return Err(ServiceError::new(
            "delegation_unavailable",
            "This coding conversation cannot receive its control access.",
            false,
        ));
    }
    let store = runtime.store.clone();
    let user_id = user_id.to_string();
    let thread_id = thread_id.to_string();
    let conversation_id = conversation_id.to_string();
    let objective = objective.to_string();
    let (control, run_dir) = run_ledger(move || {
        let control = store
            .ensure_control_run(ControlRunRequest {
                user_id: &user_id,
                thread_id: &thread_id,
                conversation_id: &conversation_id,
                objective: &objective,
                now_ms: chrono::Utc::now().timestamp_millis(),
            })
            .map_err(LedgerError::Database)?;
        let run_dir = store
            .prepare_file_channel_worker_directory(&user_id, &control.run_id, &control.worker_id)
            .map_err(LedgerError::Database)?;
        Ok((control, run_dir))
    })
    .await?;
    environment.run_dir = Some(run_dir);
    environment.run_id = Some(control.run_id);
    environment.worker_id = Some(control.worker_id);
    environment.generation = Some(control.generation);
    Ok(environment)
}

/// Reserve and provision the plan folder of a Plan-mode chat, and publish the
/// planner guide beside it. The chat needs no delegation or control Run.
pub(super) async fn provision_planning_environment(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    thread_id: &str,
    conversation_id: &str,
    request: &str,
) -> Result<PlanningEnvironment, ServiceError> {
    let unavailable = || {
        ServiceError::new(
            "planning_unavailable",
            "This plan could not be prepared. Please try again.",
            true,
        )
    };
    let store = runtime.store.clone();
    let (user_id, thread_id) = (user_id.to_string(), thread_id.to_string());
    let (conversation_id, request) = (conversation_id.to_string(), request.to_string());
    let artifacts = run_ledger(move || {
        store
            .provision_plan_for_chat(&user_id, &thread_id, &conversation_id, &request)
            .map_err(LedgerError::Database)
    })
    .await
    .map_err(|_| unavailable())?;
    publish_planner_guide(std::path::Path::new(&artifacts.worktree_path))
        .map_err(|_| unavailable())?;
    Ok(PlanningEnvironment {
        directory: artifacts.directory,
    })
}

/// The plan folder a resumed Plan-mode chat keeps writing to. A chat with no
/// recorded session is an ordinary chat and gets none.
pub(super) async fn recover_planning_environment(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    conversation_id: &str,
) -> Result<Option<PlanningEnvironment>, ServiceError> {
    let store = runtime.store.clone();
    let (user_id, conversation_id) = (user_id.to_string(), conversation_id.to_string());
    let artifacts = run_ledger(move || {
        store
            .plan_session_artifacts(&user_id, &conversation_id)
            .map_err(LedgerError::Database)
    })
    .await
    .map_err(|_| {
        ServiceError::new(
            "planning_unavailable",
            "This plan could not be prepared. Please try again.",
            true,
        )
    })?;
    Ok(artifacts.map(|artifacts| PlanningEnvironment {
        directory: artifacts.directory,
    }))
}

/// Create a managed worker conversation with a caller-owned durable identity.
///
/// Worker admission creates the attempt before the native process starts. It
/// therefore owns this UUID and can bind an execd-issued capability to the
/// exact conversation before the Harness Host launches the vendor process.
#[allow(clippy::too_many_arguments)]
pub async fn create_thread_conversation_with_id(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
    title: String,
    conversation_id: String,
    delegation_environment: Option<DomainDelegationEnvironment>,
    planning_request: Option<String>,
) -> Result<SessionReadyResult, ServiceError> {
    create_thread_conversation_with_capability(
        runtime,
        tasks,
        user_id,
        thread_id,
        harness_id,
        model_id,
        title,
        conversation_id,
        delegation_environment,
        planning_request,
        None,
    )
    .await
}

/// The same, for a conversation that gets its own Exec tools capability.
///
/// The capability is issued after the conversation is recorded, because it is
/// tied to that row, and before the agent process starts, because the process
/// is the only thing that ever holds the secret. It reaches the process through
/// the session's environment and nowhere else.
#[allow(clippy::too_many_arguments)]
pub async fn create_thread_conversation_with_capability(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
    title: String,
    conversation_id: String,
    delegation_environment: Option<DomainDelegationEnvironment>,
    planning_request: Option<String>,
    capability: Option<CapabilityGrant>,
) -> Result<SessionReadyResult, ServiceError> {
    validate_harness_selection(&harness_id, model_id.as_deref())?;
    let _admission = runtime.admit_thread_execution(&user_id, &thread_id).await;
    let scope = owned_execution_scope(
        runtime.store.clone(),
        tasks,
        user_id.clone(),
        thread_id.clone(),
    )
    .await?;
    if planning_request.is_some() {
        publish_planner_guide(std::path::Path::new(&scope.working_directory)).map_err(|_| {
            ServiceError::new(
                "planning_unavailable",
                "This plan could not be prepared. Please try again.",
                true,
            )
        })?;
    }
    let now = chrono::Utc::now().timestamp();

    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_thread_id = thread_id.clone();
    let binding_harness_id = harness_id.clone();
    let expected_harness_id = harness_id.clone();
    let binding_model_id = model_id.clone();
    let binding_conversation_id = conversation_id.clone();
    let binding_title = title.clone();
    run_ledger(move || {
        binding_store.create_conversation_binding(NewConversationBinding {
            id: &binding_conversation_id,
            thread_id: &binding_thread_id,
            user_id: &binding_user_id,
            title: &binding_title,
            title_source: "generated",
            harness_id: &binding_harness_id,
            selected_model_id: binding_model_id.as_deref(),
            adapter_version: None,
            transcript_protocol: "v2",
            now,
        })
    })
    .await?;

    let planning_environment = match planning_request.as_deref() {
        Some(request) => {
            match provision_planning_environment(
                &runtime,
                &user_id,
                &thread_id,
                &conversation_id,
                request,
            )
            .await
            {
                Ok(environment) => Some(environment),
                Err(error) => {
                    mark_conversation_failed(
                        runtime.store.clone(),
                        user_id.clone(),
                        conversation_id.clone(),
                    )
                    .await;
                    return Err(error);
                }
            }
        }
        None => None,
    };

    let delegation_environment = match delegation_environment {
        Some(environment) => match attach_control_run_identity(
            &runtime,
            &user_id,
            &thread_id,
            &conversation_id,
            &title,
            environment,
        )
        .await
        {
            Ok(environment) => Some(environment),
            Err(error) => {
                let cleanup_store = runtime.store.clone();
                let cleanup_user_id = user_id.clone();
                let cleanup_thread_id = thread_id.clone();
                let cleanup_conversation_id = conversation_id.clone();
                let _ = run_ledger(move || {
                    cleanup_store
                        .abort_control_run_for_conversation(
                            &cleanup_user_id,
                            &cleanup_thread_id,
                            &cleanup_conversation_id,
                            chrono::Utc::now().timestamp_millis(),
                        )
                        .map_err(LedgerError::Database)
                })
                .await;
                mark_conversation_failed(
                    runtime.store.clone(),
                    user_id.clone(),
                    conversation_id.clone(),
                )
                .await;
                return Err(error);
            }
        },
        None => None,
    };

    let mcp_token = match capability {
        Some(grant) => {
            let store = runtime.store.clone();
            let (owner, thread, conversation) =
                (user_id.clone(), thread_id.clone(), conversation_id.clone());
            let issued = run_ledger(move || {
                store
                    .issue_conversation_capability(
                        &owner,
                        &thread,
                        &conversation,
                        grant.run_id.as_deref(),
                        grant.deadline_at_ms,
                        chrono::Utc::now().timestamp_millis(),
                    )
                    .map_err(LedgerError::Database)
            })
            .await;
            match issued {
                Ok(token) => Some(token),
                Err(error) => {
                    mark_conversation_failed(
                        runtime.store.clone(),
                        user_id.clone(),
                        conversation_id.clone(),
                    )
                    .await;
                    return Err(error);
                }
            }
        }
        None => None,
    };

    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::SessionCreateRequest(SessionCreateRequest {
                harness_id: HarnessId(harness_id),
                model_id,
                op: "session.create".into(),
                session_id: conversation_id.clone(),
                thread_id,
                worktree_path: scope.working_directory,
                transcript_protocol: Some(SessionCreateRequestTranscriptProtocol::V2),
                session_mode: None,
                delegation_environment: delegation_environment.map(delegation_for_host),
                planning_environment,
                mcp_token,
            }),
        )
        .await;
    let ready = match response {
        Ok(HarnessResponse::SessionReadyResult(ready)) => ready,
        Ok(_) => {
            mark_conversation_failed(runtime.store.clone(), user_id, conversation_id).await;
            return Err(unexpected_response());
        }
        Err(error) => {
            // The host may still finish creating this native session after we
            // stopped waiting, so reclaim it rather than leave a vendor process
            // bound to a conversation the ledger has just marked failed.
            reclaim_unacknowledged_session(&runtime, &user_id, &conversation_id, &error).await;
            mark_conversation_failed(runtime.store.clone(), user_id, conversation_id).await;
            return Err(error);
        }
    };
    ensure_ready_binding(&ready, &conversation_id, &expected_harness_id)?;

    let bind_store = runtime.store.clone();
    let bind_user_id = user_id;
    let bind_conversation_id = conversation_id;
    let native_session_id = ready.binding.native_session_id.clone();
    let selected_model_id = ready.binding.model_id.clone();
    let adapter_version = ready.binding.adapter_version.clone();
    let binding_generation = ready.binding.binding_generation;
    let terminal_assistant_contract = ready.capabilities.terminal_assistant_contract.to_string();
    let native_reconciliation = ready.capabilities.native_reconciliation.to_string();
    run_ledger(move || {
        bind_store.bind_native_session(BindNativeSession {
            user_id: &bind_user_id,
            conversation_id: &bind_conversation_id,
            native_session_id: native_session_id.as_deref(),
            selected_model_id: selected_model_id.as_deref(),
            adapter_version: Some(&adapter_version),
            binding_generation,
            terminal_assistant_contract: &terminal_assistant_contract,
            native_reconciliation: &native_reconciliation,
            now: chrono::Utc::now().timestamp(),
        })
    })
    .await?;
    Ok(ready)
}

/// Send one bounded prompt into a managed conversation and record the user turn.
///
/// This is the delegation-side send. It is deliberately the same path an
/// ordinary message takes - connect, admit under the thread lease, write the
/// durable user turn, then dispatch - minus the composer-only concerns
/// (attachments, continuation tickets, pasted files) a delegated task never has.
/// Keeping it on this path is why a worker's first message appears in its
/// transcript exactly like any other, and why a failed dispatch never records a
/// task the coding agent did not receive.
pub async fn send_conversation_text(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    text: String,
    effort: Option<String>,
) -> Result<(), ServiceError> {
    send_conversation_text_with_recovery_delegation(
        runtime,
        tasks,
        user_id,
        conversation_id,
        text,
        effort,
        None,
    )
    .await
}

/// Send text while supplying a freshly minted delegation capability only if a
/// recovered parent must create a new native attachment.
#[allow(clippy::too_many_arguments)]
pub async fn send_conversation_text_with_recovery_delegation(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    text: String,
    effort: Option<String>,
    delegation_environment: Option<DomainDelegationEnvironment>,
) -> Result<(), ServiceError> {
    if text.trim().is_empty() || text.len() > crate::store::ledger::MAX_TEXT_BYTES {
        return Err(ServiceError::new(
            "task_too_large",
            "This task is too large to send as one message.",
            false,
        ));
    }
    validate_effort(effort.as_deref())?;
    let _ = &tasks;
    ensure_harness_session_connected_with_delegation(
        runtime.clone(),
        tasks,
        user_id.clone(),
        conversation_id.clone(),
        delegation_environment,
    )
    .await?;
    require_writable_transcript(&runtime)?;
    let (binding, _admission) =
        active_binding_with_admission(&runtime, &user_id, &conversation_id).await?;

    let item_id = Uuid::new_v4().to_string();
    let turn_id = Uuid::new_v4().to_string();
    let append_store = runtime.store.clone();
    let append_user_id = user_id.clone();
    let append_conversation_id = conversation_id.clone();
    let append_text = text.clone();
    let append_harness_id = binding.harness_id.clone();
    let append_model_id = binding.selected_model_id.clone();
    let append_adapter_version = binding.adapter_version.clone();
    let append_turn_id = turn_id.clone();
    let append_item_id = item_id.clone();
    run_ledger(move || {
        let now = chrono::Utc::now().timestamp();
        append_store.begin_user_turn_with_attachments(
            BeginUserTurn {
                item: AppendItem {
                    id: &append_item_id,
                    conversation_id: &append_conversation_id,
                    user_id: &append_user_id,
                    source: ItemSource::User,
                    kind: ItemKind::UserMessage,
                    native_event_id: None,
                    turn_id: None,
                    parent_item_id: None,
                    content_origin: ContentOrigin::HumanProvided,
                    rights_basis: "user_authored",
                    text_content: Some(&append_text),
                    payload_json: None,
                    now,
                },
                turn: NewTurn {
                    id: &append_turn_id,
                    conversation_id: &append_conversation_id,
                    user_item_id: &append_item_id,
                    native_turn_id: None,
                    harness_id: &append_harness_id,
                    model_id: append_model_id.as_deref(),
                    adapter_version: append_adapter_version.as_deref(),
                    now,
                },
            },
            &[],
        )?;
        Ok(())
    })
    .await?;

    let response = runtime
        .clone()
        .request(
            user_id,
            HarnessRequest::SessionSendRequest(SessionSendRequest {
                exec_turn_id: turn_id.clone(),
                op: "session.send".into(),
                session_id: conversation_id,
                text,
                effort,
            }),
        )
        .await;
    match response {
        Ok(HarnessResponse::AcknowledgedResult(_)) => Ok(()),
        Ok(_) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(unexpected_response())
        }
        Err(error) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(error)
        }
    }
}
