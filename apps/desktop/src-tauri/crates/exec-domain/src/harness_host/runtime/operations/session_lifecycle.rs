//! session lifecycle operation bodies.

use super::super::*;

pub async fn harness_session_create(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
) -> Result<SessionReadyResult, ServiceError> {
    create_thread_conversation(
        runtime.clone(),
        tasks.clone(),
        user_id,
        thread_id,
        harness_id,
        model_id,
        "New chat".to_string(),
    )
    .await
}

pub async fn harness_session_resume(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
) -> Result<SessionReadyResult, ServiceError> {
    resume_harness_session_serialized(runtime.clone(), tasks.clone(), user_id, conversation_id)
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
