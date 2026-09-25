//! session lifecycle operation bodies.

use super::super::*;

/// Open the Managed chat a person creates directly.
///
/// The caller owns the conversation id and may hand in a root delegation
/// environment, so this chat - the top of any delegation tree - can start and
/// coordinate workers through the same `execctl` door a worker uses. Both are
/// optional inputs a person-opened chat would otherwise not have, and the create
/// path is exactly the one a worker chat takes, so there is only ever one kind
/// of Managed conversation.
#[allow(clippy::too_many_arguments)]
pub async fn harness_session_create(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
    conversation_id: String,
    delegation_environment: Option<crate::orchestration::delegation::WorkerDelegationEnvironment>,
    planning_request: Option<String>,
) -> Result<SessionReadyResult, ServiceError> {
    create_thread_conversation_with_id(
        runtime.clone(),
        tasks.clone(),
        user_id,
        thread_id,
        harness_id,
        model_id,
        "New chat".to_string(),
        conversation_id,
        delegation_environment,
        planning_request,
    )
    .await
}

pub async fn harness_session_resume(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    delegation_environment: Option<crate::orchestration::delegation::WorkerDelegationEnvironment>,
) -> Result<SessionReadyResult, ServiceError> {
    resume_harness_session_serialized_with_delegation(
        runtime.clone(),
        tasks.clone(),
        user_id,
        conversation_id,
        delegation_environment,
    )
    .await
}

pub async fn harness_session_interrupt(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let runtime = runtime.clone();
    let (_binding, _admission) =
        active_binding_with_admission(&runtime, &user_id, &conversation_id).await?;

    match runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::SessionInterruptRequest(SessionInterruptRequest {
                op: "session.interrupt".into(),
                session_id: conversation_id,
            }),
        )
        .await?
    {
        HarnessResponse::AcknowledgedResult(result) => Ok(result),
        _ => Err(unexpected_response()),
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
