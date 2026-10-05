//! Serialized durable-session resumption.

use super::*;

/// A single renderer usually shares resume work before it reaches native code,
/// but the command boundary must preserve that invariant for simultaneous
/// sends or a second window as well. The lock is scoped to one conversation,
/// so unrelated coding agents still prepare concurrently.
pub async fn resume_harness_session_serialized(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
) -> Result<SessionReadyResult, ServiceError> {
    resume_harness_session_serialized_with_delegation(
        runtime,
        tasks,
        user_id,
        conversation_id,
        None,
    )
    .await
}

/// Resume under the per-conversation attachment gate while replacing a
/// daemon-lifetime root capability when one was issued for this attachment.
pub async fn resume_harness_session_serialized_with_delegation(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    delegation_environment: Option<crate::orchestration::delegation::WorkerDelegationEnvironment>,
) -> Result<SessionReadyResult, ServiceError> {
    let gate = runtime.attachment_gate(&user_id, &conversation_id);
    let _preparing = gate.lock().await;
    resume_harness_session_with_delegation(
        runtime,
        tasks,
        user_id,
        conversation_id,
        delegation_environment,
    )
    .await
}

/// Restore the native attachment for one durable conversation.
///
/// Its serialized callers share this one validation, binding, and recovery
/// sequence for every way a conversation can become attached.
pub async fn resume_harness_session(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
) -> Result<SessionReadyResult, ServiceError> {
    resume_harness_session_with_delegation(runtime, tasks, user_id, conversation_id, None).await
}

/// Restore one durable conversation, optionally replacing daemon-lifetime
/// credentials for a recovered orchestration parent.
async fn resume_harness_session_with_delegation(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    delegation_environment: Option<crate::orchestration::delegation::WorkerDelegationEnvironment>,
) -> Result<SessionReadyResult, ServiceError> {
    let (binding, _admission) =
        active_binding_with_admission(&runtime, &user_id, &conversation_id).await?;
    let native_session_id = match binding.native_session_id.clone() {
        Some(native_session_id) => native_session_id,
        None => {
            mark_conversation_failed(
                runtime.store.clone(),
                user_id.clone(),
                conversation_id.clone(),
            )
            .await;
            return Err(ServiceError::new(
                "harness_session_unavailable",
                "This coding conversation cannot be resumed.",
                false,
            ));
        }
    };
    let scope = owned_execution_scope(
        runtime.store.clone(),
        tasks.clone(),
        user_id.clone(),
        binding.thread_id.clone(),
    )
    .await?;

    let delegation_environment = match delegation_environment {
        Some(environment) => Some(
            super::conversation_create::attach_control_run_identity(
                &runtime,
                &user_id,
                &binding.thread_id,
                &conversation_id,
                &binding.title,
                environment,
            )
            .await?,
        ),
        None => None,
    };

    let planning_environment = super::conversation_create::recover_planning_environment(
        &runtime,
        &user_id,
        &conversation_id,
    )
    .await?;

    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::SessionResumeRequest(SessionResumeRequest {
                harness_id: HarnessId(binding.harness_id.clone()),
                model_id: binding.selected_model_id.clone(),
                native_session_id,
                op: "session.resume".into(),
                session_id: conversation_id.clone(),
                thread_id: binding.thread_id,
                worktree_path: scope.working_directory,
                delegation_environment: delegation_environment
                    .map(super::conversation_create::delegation_for_host),
                planning_environment,
                transcript_protocol: Some(match binding.transcript_protocol.as_str() {
                    "v1" => SessionResumeRequestTranscriptProtocol::V1,
                    "v2" => SessionResumeRequestTranscriptProtocol::V2,
                    _ => {
                        return Err(ServiceError::new(
                            "harness_session_unavailable",
                            "This coding conversation cannot be resumed.",
                            false,
                        ));
                    }
                }),
            }),
        )
        .await;
    let ready = match response {
        Ok(HarnessResponse::SessionReadyResult(ready)) => ready,
        Ok(_) => {
            mark_conversation_failed(
                runtime.store.clone(),
                user_id.clone(),
                conversation_id.clone(),
            )
            .await;
            return Err(unexpected_response());
        }
        Err(error) => {
            // Same ambiguity as create: a late resume would rebind a native
            // session to a conversation the desktop has already failed.
            reclaim_unacknowledged_session(&runtime, &user_id, &conversation_id, &error).await;
            mark_conversation_failed(
                runtime.store.clone(),
                user_id.clone(),
                conversation_id.clone(),
            )
            .await;
            return Err(error);
        }
    };
    if let Err(error) = ensure_ready_binding(&ready, &conversation_id, &binding.harness_id) {
        mark_conversation_failed(
            runtime.store.clone(),
            user_id.clone(),
            conversation_id.clone(),
        )
        .await;
        return Err(error);
    }

    // The current Host epoch already owns this exact attachment.
    // Rebinding here would overwrite an in-flight conversation state and queue
    // reconciliation against a turn the live Host is already streaming.
    if ready.reused {
        if let Some(state) = ConversationState::recoverable_from_live_phase(ready.binding.phase) {
            let repair_store = runtime.store.clone();
            let repair_user_id = user_id.clone();
            let repair_conversation_id = conversation_id.clone();
            // A successful live response remains usable if the best-effort
            // repair cannot reach SQLite. Returning an error here would
            // recreate the false recovery surface this branch prevents.
            let _ = run_ledger(move || {
                repair_store.repair_failed_conversation_state(
                    &repair_user_id,
                    &repair_conversation_id,
                    state,
                    chrono::Utc::now().timestamp(),
                )
            })
            .await;
        }
        return Ok(ready);
    }

    let bind_store = runtime.store.clone();
    let bind_user_id = user_id.clone();
    let bind_conversation_id = conversation_id.clone();
    let adapter_version = ready.binding.adapter_version.clone();
    let selected_model_id = ready.binding.model_id.clone();
    let native_session_id = ready.binding.native_session_id.clone();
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

    // The bind above moved this conversation from `creating` to `ready` in
    // SQLite, and nothing else will tell an open view about it. A conversation
    // that was resumed rather than created has no first turn, no streamed
    // event, and therefore no other reason to refresh - so without this it
    // renders its opening state forever.
    //
    // Announced here, at the boundary that owns the transition, rather than in
    // the one caller that happened to notice: every resume path has the same
    // gap. A view that is not open ignores it.
    crate::event_sink::emit(
        runtime.events.as_ref(),
        EventScope::Everyone,
        HARNESS_RESYNCHRONISE,
        conversation_id.clone(),
    );

    schedule_native_reconciliation(runtime.clone(), user_id, conversation_id);
    Ok(ready)
}

/// A renderer's cached session metadata is not proof that the current Host
/// process still owns the native attachment. Before admitting a new message,
/// restore the durable conversation when this Host epoch does not list it.
///
/// The check is only an optimization for live sessions. The per-conversation
/// gate makes a waiter recheck after the active preparation settles, so only
/// one request can start an attachment for this durable binding.
pub async fn ensure_harness_session_connected(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
) -> Result<(), ServiceError> {
    ensure_harness_session_connected_with_delegation(runtime, tasks, user_id, conversation_id, None)
        .await
}

/// Connect a durable parent using a capability minted for the current daemon.
///
/// The capability is only passed when this Host has no live attachment. Once a
/// session is connected, this preserves its current native process and avoids
/// replacing credentials during ordinary turns.
pub async fn ensure_harness_session_connected_with_delegation(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    delegation_environment: Option<crate::orchestration::delegation::WorkerDelegationEnvironment>,
) -> Result<(), ServiceError> {
    let gate = runtime.attachment_gate(&user_id, &conversation_id);
    let _preparing = gate.lock().await;
    let connected = runtime
        .current_session_ids(&user_id)
        .map(|session_ids| {
            session_ids
                .iter()
                .any(|session_id| session_id == &conversation_id)
        })
        .unwrap_or(false);
    if connected {
        return Ok(());
    }
    resume_harness_session_with_delegation(
        runtime,
        tasks,
        user_id,
        conversation_id,
        delegation_environment,
    )
    .await
    .map(|_| ())
}
