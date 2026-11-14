//! session lifecycle operation bodies.

use super::super::*;

/// Open the Managed chat a person creates directly.
///
/// The caller owns the conversation id. The create path is exactly the one a
/// worker chat takes, so there is only ever one kind of Managed conversation.
#[allow(clippy::too_many_arguments)]
pub async fn harness_session_create(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
    conversation_id: String,
    planning_request: Option<String>,
    user_mcp_caller: Option<UserMcpCaller>,
) -> Result<SessionReadyResult, ServiceError> {
    let store = runtime.store.clone();
    let (owner, thread) = (user_id.clone(), thread_id.clone());
    let is_repository = run_ledger(move || {
        Ok(store
            .thread(&owner, &thread)
            .map_err(LedgerError::Database)?
            .is_some_and(|thread| thread.kind == ThreadKind::Repository))
    })
    .await?;
    if is_repository {
        return create_requested_conversation(
            runtime,
            tasks,
            user_id,
            thread_id,
            harness_id,
            model_id,
            conversation_id,
            planning_request,
            user_mcp_caller,
        )
        .await;
    }
    create_thread_conversation_with_id(
        runtime.clone(),
        tasks.clone(),
        user_id,
        thread_id,
        harness_id,
        model_id,
        "New chat".to_string(),
        conversation_id,
        planning_request,
        user_mcp_caller,
    )
    .await
}

/// An explicitly personal chat creates its own Task scope and replays one stable identity.
pub async fn harness_personal_session_create(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    source_thread_id: String,
    harness_id: String,
    model_id: Option<String>,
    conversation_id: String,
) -> Result<SessionReadyResult, ServiceError> {
    create_personal_conversation(
        runtime,
        tasks,
        user_id,
        source_thread_id,
        harness_id,
        model_id,
        conversation_id,
    )
    .await
}

pub async fn harness_session_resume(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    native_caller: Option<UserMcpCaller>,
) -> Result<SessionReadyResult, ServiceError> {
    resume_harness_session_serialized(
        runtime.clone(),
        tasks.clone(),
        user_id,
        conversation_id,
        native_caller,
    )
    .await
}

async fn settle_orphaned_open_turn(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    conversation_id: &str,
) -> Result<bool, ServiceError> {
    let store = runtime.store.clone();
    let uid = user_id.to_owned();
    let cid = conversation_id.to_owned();
    run_ledger(move || {
        let Some(_owned) = store.conversation_binding(&uid, &cid)? else {
            return Err(LedgerError::UnknownConversation);
        };
        let Some(turn_id) = store.latest_open_turn_id(&cid)? else {
            return Ok(false);
        };
        store.complete_turn(
            &turn_id,
            TurnTerminalState::Interrupted,
            chrono::Utc::now().timestamp(),
        )?;
        Ok(true)
    })
    .await
}

pub async fn harness_session_interrupt(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let runtime = runtime.clone();
    let (_binding, _admission) =
        match active_binding_with_admission(&runtime, &user_id, &conversation_id).await {
            Ok(pair) => pair,
            Err(error) => {
                if settle_orphaned_open_turn(&runtime, &user_id, &conversation_id)
                    .await
                    .unwrap_or(false)
                {
                    runtime.forget_session(&conversation_id);
                    return Ok(AcknowledgedResult {
                        op: "acknowledged".into(),
                        session_id: Some(conversation_id),
                    });
                }
                return Err(error);
            }
        };

    match runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::SessionInterruptRequest(SessionInterruptRequest {
                op: "session.interrupt".into(),
                session_id: conversation_id.clone(),
            }),
        )
        .await
    {
        Ok(HarnessResponse::AcknowledgedResult(result)) => Ok(result),
        Ok(_) => Err(unexpected_response()),
        Err(error) if error.code == "unknown_session" => {
            let _ = settle_orphaned_open_turn(&runtime, &user_id, &conversation_id).await;
            runtime.forget_session(&conversation_id);
            Ok(AcknowledgedResult {
                op: "acknowledged".into(),
                session_id: Some(conversation_id),
            })
        }
        Err(error) => Err(error),
    }
}

pub async fn harness_session_close(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let runtime = runtime.clone();
    close_conversation_for_archive(runtime, user_id, conversation_id).await
}
