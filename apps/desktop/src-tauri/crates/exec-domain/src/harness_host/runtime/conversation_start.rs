//! Shared startup for an already persisted managed conversation.

use super::conversation_planning::{
    provision_planning_environment, recover_loop_planning_environment, recover_planning_environment,
};
use super::*;
use crate::store::mcp_capabilities::CapabilityGrant;

pub(super) struct ConversationStart {
    pub user_id: String,
    pub thread_id: String,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub title: String,
    pub conversation_id: String,
    pub planning_request: Option<String>,
    pub capability: Option<CapabilityGrant>,
    pub user_mcp_caller: Option<UserMcpCaller>,
}

/// Ends the control run a failed creation allocated, so it cannot outlive its conversation.
async fn abort_control_run(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    thread_id: &str,
    conversation_id: &str,
) {
    let store = runtime.store.clone();
    let (u, t, c) = (
        user_id.to_owned(),
        thread_id.to_owned(),
        conversation_id.to_owned(),
    );
    let _ = run_ledger(move || {
        store
            .abort_control_run_for_conversation(&u, &t, &c, chrono::Utc::now().timestamp_millis())
            .map_err(LedgerError::Database)
    })
    .await;
}

pub(super) async fn start_bound_conversation(
    runtime: Arc<HarnessHostRuntime>,
    scope: ExecutionScope,
    request: ConversationStart,
) -> Result<SessionReadyResult, ServiceError> {
    let (user, thread, conversation) = (
        request.user_id.clone(),
        request.thread_id.clone(),
        request.conversation_id.clone(),
    );
    let (mut allocated, mut native_created) = (false, false);
    let outcome = start_bound_inner(
        runtime.clone(),
        scope,
        request,
        &mut allocated,
        &mut native_created,
    )
    .await;
    if let Err(error) = &outcome {
        let store = runtime.store.clone();
        let id = conversation.clone();
        let _ = run_ledger(move || {
            store
                .revoke_conversation_capability(&id, chrono::Utc::now().timestamp_millis())
                .map_err(LedgerError::Database)
        })
        .await;
        // A failed binding cannot authorize work, even while native close needs a retry.
        if native_created || error.code == HARNESS_TIMEOUT_CODE {
            let _ = close_failed_startup(&runtime, &user, &conversation).await;
        }
        if allocated {
            abort_control_run(&runtime, &user, &thread, &conversation).await;
        }
        mark_conversation_failed(runtime.store.clone(), user, conversation).await;
    }
    outcome
}

async fn start_bound_inner(
    runtime: Arc<HarnessHostRuntime>,
    scope: ExecutionScope,
    request: ConversationStart,
    allocated_control: &mut bool,
    native_created: &mut bool,
) -> Result<SessionReadyResult, ServiceError> {
    let ConversationStart {
        user_id,
        thread_id,
        harness_id,
        model_id,
        title,
        conversation_id,
        planning_request,
        capability,
        user_mcp_caller,
    } = request;
    let expected_harness_id = harness_id.clone();
    let planning_environment = match planning_request.as_deref() {
        Some(request) => {
            match recover_planning_environment(&runtime, &user_id, &conversation_id).await? {
                Some(environment) => Some(environment),
                None => Some(
                    provision_planning_environment(
                        &runtime,
                        &user_id,
                        &thread_id,
                        &conversation_id,
                        request,
                    )
                    .await?,
                ),
            }
        }
        None => match capability
            .as_ref()
            .and_then(|grant| grant.run_id.as_deref())
        {
            Some(run_id) => {
                recover_loop_planning_environment(&runtime, &user_id, &thread_id, run_id).await?
            }
            None if capability.is_none() => {
                recover_planning_environment(&runtime, &user_id, &conversation_id).await?
            }
            None => None,
        },
    };

    let explicit_grant = capability.is_some();
    let awaiting_plan_approval = if planning_request.is_some() {
        true
    } else if !explicit_grant {
        let store = runtime.store.clone();
        let (owner, thread, chat) = (user_id.clone(), thread_id.clone(), conversation_id.clone());
        run_ledger(move || {
            let is_plan = store
                .has_plan_session(&owner, &chat)
                .map_err(LedgerError::Database)?;
            if !is_plan {
                return Ok(false);
            }
            let has_run = store
                .control_run_for_conversation(&owner, &thread, &chat)
                .map_err(LedgerError::Database)?
                .is_some();
            Ok(!has_run)
        })
        .await?
    } else {
        false
    };
    // An interactive grant may fail after allocating its control root.
    *allocated_control = !explicit_grant && !awaiting_plan_approval;
    let (mcp_token, allocated) = prepare_conversation_capability(
        runtime.store.clone(),
        user_id.clone(),
        thread_id.clone(),
        conversation_id.clone(),
        harness_id.clone(),
        title.clone(),
        scope.is_repository_thread,
        awaiting_plan_approval,
        capability,
    )
    .await?;
    *allocated_control = allocated;
    let worktree_path = resolve_conversation_worktree(
        runtime.store.clone(),
        user_id.clone(),
        conversation_id.clone(),
        scope.working_directory,
    )
    .await?;
    let file_policy =
        resolve_conversation_file_policy(runtime.store.clone(), conversation_id.clone()).await?;

    let custom_mcp_config = super::user_mcp_admission::configuration(
        &runtime,
        &user_id,
        &conversation_id,
        &harness_id,
        &file_policy,
        explicit_grant,
        user_mcp_caller,
    )
    .await?;
    let response = runtime
        .clone()
        .request_in_epoch(
            user_id.clone(),
            HarnessRequest::SessionCreateRequest(SessionCreateRequest {
                harness_id: HarnessId(harness_id),
                model_id,
                op: "session.create".into(),
                session_id: conversation_id.clone(),
                thread_id: thread_id.clone(),
                worktree_path,
                transcript_protocol: Some(SessionCreateRequestTranscriptProtocol::V2),
                session_mode: None,
                planning_environment,
                mcp_token,
                file_policy,
                custom_mcp_config,
            }),
        )
        .await;
    let (response, epoch) = response?;
    let ready = match response {
        HarnessResponse::SessionReadyResult(ready) => ready,
        _ => return Err(unexpected_response()),
    };
    *native_created = true;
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
    epoch.remember_durable_ready(&ready);
    Ok(ready)
}

/// A failed startup may retry only after the prior native attachment is gone.
pub(super) async fn close_failed_startup(
    runtime: &Arc<HarnessHostRuntime>,
    user: &str,
    conversation: &str,
) -> Result<(), ServiceError> {
    let response = tokio::time::timeout(
        deadlines::HARNESS_NATIVE_DEADLINE,
        runtime.request_session_close(user, conversation),
    )
    .await
    .map_err(|_| {
        ServiceError::new(
            HARNESS_TIMEOUT_CODE,
            "Exec stopped waiting for the coding agent. Try again.",
            true,
        )
    })??;
    match response {
        None => {}
        Some(Ok(HarnessResponse::AcknowledgedResult(ack)))
            if ack.session_id.as_deref() == Some(conversation) => {}
        Some(Err(error)) => return Err(error),
        _ => return Err(unexpected_response()),
    }
    runtime.forget_session(conversation);
    Ok(())
}
