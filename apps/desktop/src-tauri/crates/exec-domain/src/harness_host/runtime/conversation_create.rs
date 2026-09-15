//! Durable conversation creation and delegated text dispatch.

use super::*;
use crate::harness_host::protocol::WorkerDelegationEnvironment;
use crate::orchestration::delegation::WorkerDelegationEnvironment as DomainDelegationEnvironment;

/// Create one managed conversation in a thread and connect its native session.
///
/// This is the shared body of `harness_session_create`. Delegation reuses it so
/// a worker chat is created down the exact same path as a chat a person opens -
/// same ownership resolution, same binding, same reconnect isolation - and can
/// never become a second, subtly different kind of conversation. The only
/// difference a caller may set is the initial title, so a worker tab reads as
/// its task rather than "New chat".
#[allow(clippy::too_many_arguments)]
pub async fn create_thread_conversation(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
    title: String,
) -> Result<SessionReadyResult, ServiceError> {
    create_thread_conversation_with_id(
        runtime,
        tasks,
        user_id,
        thread_id,
        harness_id,
        model_id,
        title,
        Uuid::new_v4().to_string(),
        None,
    )
    .await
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

    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::SessionCreateRequest(SessionCreateRequest {
                harness_id: HarnessId(harness_id),
                model_id,
                op: "session.create".into(),
                plan_policy: None,
                session_id: conversation_id.clone(),
                thread_id,
                worktree_path: scope.working_directory,
                transcript_protocol: Some(SessionCreateRequestTranscriptProtocol::V2),
                delegation_environment: delegation_environment.map(|environment| {
                    WorkerDelegationEnvironment {
                        capability: environment.capability,
                        daemon_endpoint: environment.daemon_endpoint,
                        execctl_directory: environment.execctl_directory,
                    }
                }),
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
) -> Result<(), ServiceError> {
    if text.trim().is_empty() || text.len() > crate::store::ledger::MAX_TEXT_BYTES {
        return Err(ServiceError::new(
            "task_too_large",
            "This task is too large to send as one message.",
            false,
        ));
    }
    let _ = &tasks;
    ensure_harness_session_connected(
        runtime.clone(),
        tasks,
        user_id.clone(),
        conversation_id.clone(),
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
                effort: None,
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
