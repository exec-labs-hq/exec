//! Native resume over an already validated binding and already held admissions.

use super::*;

#[path = "resume_binding.rs"]
mod binding;

/// Resume a native session for a caller that already holds this conversation's
/// attachment gate and its thread's read admission. Neither is reacquired, so
/// a queued Stop writer cannot deadlock behind this call.
pub async fn resume_admitted_session(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    _attachment: &tokio::sync::OwnedMutexGuard<()>,
    _admission: &OwnedRwLockReadGuard<()>,
) -> Result<SessionReadyResult, ServiceError> {
    let store = runtime.store.clone();
    let (user, conversation) = (user_id.clone(), conversation_id.clone());
    let binding = run_ledger(move || {
        store
            .active_conversation_binding(&user, &conversation)?
            .ok_or(LedgerError::UnknownConversation)
    })
    .await?;
    resume_prepared(runtime, tasks, user_id, conversation_id, None, binding).await
}

/// The shared resume body; the caller owns every admission it needs.
pub(super) async fn resume_prepared(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    native_caller: Option<UserMcpCaller>,
    binding: ConversationBinding,
) -> Result<SessionReadyResult, ServiceError> {
    if let Some(ready) = super::personal_draft_start::start_if_unstarted(
        runtime.clone(),
        tasks.clone(),
        user_id.clone(),
        conversation_id.clone(),
        &binding,
        native_caller.clone(),
    )
    .await?
    {
        return Ok(ready);
    }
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

    let planning_environment = super::conversation_create::recover_planning_environment(
        &runtime,
        &user_id,
        &conversation_id,
    )
    .await?;
    let worktree_path = resolve_conversation_worktree(
        runtime.store.clone(),
        user_id.clone(),
        conversation_id.clone(),
        scope.working_directory,
    )
    .await?;
    let control_store = runtime.store.clone();
    let (control_user, control_thread, control_conversation) = (
        user_id.clone(),
        binding.thread_id.clone(),
        conversation_id.clone(),
    );
    // A native approval allocates the control root. Editable plan files cannot grant tools.
    let awaiting_plan_approval = run_ledger(move || {
        let is_plan = control_store
            .has_plan_session(&control_user, &control_conversation)
            .map_err(LedgerError::Database)?;
        let exists = control_store
            .control_run_for_conversation(&control_user, &control_thread, &control_conversation)
            .map_err(LedgerError::Database)?
            .is_some();
        if exists {
            let _ = control_store
                .ensure_control_run(crate::store::orchestration::ControlRunRequest {
                    user_id: &control_user,
                    thread_id: &control_thread,
                    conversation_id: &control_conversation,
                    objective: "Chat",
                    now_ms: chrono::Utc::now().timestamp_millis(),
                })
                .map_err(LedgerError::Database)?;
        }
        Ok(is_plan && !exists)
    })
    .await?;

    let mcp_token = prepare_resume_capability(
        &runtime,
        &user_id,
        &binding.thread_id,
        &conversation_id,
        &binding.harness_id,
        awaiting_plan_approval,
    )
    .await?;
    let file_policy =
        resolve_conversation_file_policy(runtime.store.clone(), conversation_id.clone()).await?;
    let custom_mcp_config = super::user_mcp_admission::configuration(
        &runtime,
        &user_id,
        &conversation_id,
        &binding.harness_id,
        &file_policy,
        native_caller.is_none(),
        native_caller.clone(),
    )
    .await?;
    let transcript_protocol_str = binding.transcript_protocol.as_str();
    if !matches!(transcript_protocol_str, "v1" | "v2") {
        return Err(ServiceError::new(
            "harness_session_unavailable",
            "This coding conversation cannot be resumed.",
            false,
        ));
    }
    let response = runtime
        .clone()
        .request_in_epoch(
            user_id.clone(),
            HarnessRequest::SessionResumeRequest(SessionResumeRequest {
                harness_id: HarnessId(binding.harness_id.clone()),
                model_id: binding.selected_model_id.clone(),
                native_session_id,
                op: "session.resume".into(),
                session_id: conversation_id.clone(),
                thread_id: binding.thread_id.clone(),
                worktree_path: worktree_path.clone(),
                planning_environment: planning_environment.clone(),
                mcp_token: mcp_token.clone(),
                file_policy,
                custom_mcp_config: custom_mcp_config.clone(),
                transcript_protocol: Some(if transcript_protocol_str == "v1" {
                    SessionResumeRequestTranscriptProtocol::V1
                } else {
                    SessionResumeRequestTranscriptProtocol::V2
                }),
            }),
        )
        .await;
    let response = if let Err(resume_err) = &response {
        let check_store = runtime.store.clone();
        let check_conv = conversation_id.clone();
        let zero_turns = resume_err.code != HARNESS_CAPACITY_CODE
            && resume_err.code != "needs_sign_in"
            && resume_err.code != "not_installed"
            && run_ledger(move || Ok(check_store.turn_count(&check_conv).unwrap_or(1) == 0))
                .await
                .unwrap_or(false);
        if zero_turns {
            let create_proto = if transcript_protocol_str == "v1" {
                SessionCreateRequestTranscriptProtocol::V1
            } else {
                SessionCreateRequestTranscriptProtocol::V2
            };
            runtime
                .clone()
                .request_in_epoch(
                    user_id.clone(),
                    HarnessRequest::SessionCreateRequest(SessionCreateRequest {
                        harness_id: HarnessId(binding.harness_id.clone()),
                        model_id: binding.selected_model_id.clone(),
                        op: "session.create".into(),
                        session_id: conversation_id.clone(),
                        thread_id: binding.thread_id,
                        worktree_path,
                        transcript_protocol: Some(create_proto),
                        session_mode: None,
                        planning_environment,
                        mcp_token,
                        file_policy,
                        custom_mcp_config,
                    }),
                )
                .await
        } else {
            response
        }
    } else {
        response
    };
    let (ready, epoch) = match response {
        Ok((HarnessResponse::SessionReadyResult(ready), epoch)) => (ready, epoch),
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
            // A full Host created nothing and changed no durable state. The
            // chat stays resumable so a later wake can repeat this request.
            if error.code == HARNESS_CAPACITY_CODE {
                return Err(error);
            }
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

    binding::record(runtime, epoch, user_id, conversation_id, ready).await
}
