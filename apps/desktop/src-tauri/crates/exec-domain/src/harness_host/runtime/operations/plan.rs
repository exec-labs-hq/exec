//! plan operation bodies.

use super::super::*;

pub async fn plan_harness_session_create(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    plan_id: String,
    repository_id: String,
    harness_id: String,
    model_id: Option<String>,
) -> Result<SessionReadyResult, ServiceError> {
    open_plan_session(
        runtime.clone(),
        user_id,
        plan_id,
        Some(repository_id),
        harness_id,
        model_id,
        None,
    )
    .await
}

pub async fn plan_harness_session_send(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    plan_id: String,
    session_id: String,
    text: String,
) -> Result<AcknowledgedResult, ServiceError> {
    if text.trim().is_empty() {
        return Err(ServiceError::new(
            "empty_task",
            "Enter a task before sending it.",
            false,
        ));
    }
    if text.len() > crate::store::ledger::MAX_TEXT_BYTES {
        return Err(ServiceError::new(
            "task_too_large",
            "This task is too large to send as one message.",
            false,
        ));
    }
    let runtime = runtime.clone();
    runtime.require_plan_session(&user_id, &plan_id, &session_id)?;
    match runtime
        .request(
            user_id,
            HarnessRequest::SessionSendRequest(SessionSendRequest {
                exec_turn_id: Uuid::new_v4().to_string(),
                op: "session.send".into(),
                session_id,
                text,
                effort: None,
            }),
        )
        .await?
    {
        HarnessResponse::AcknowledgedResult(result) => Ok(result),
        _ => Err(unexpected_response()),
    }
}

pub async fn plan_harness_session_interrupt(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    plan_id: String,
    session_id: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let runtime = runtime.clone();
    runtime.require_plan_session(&user_id, &plan_id, &session_id)?;
    match runtime
        .request(
            user_id,
            HarnessRequest::SessionInterruptRequest(SessionInterruptRequest {
                op: "session.interrupt".into(),
                session_id,
            }),
        )
        .await?
    {
        HarnessResponse::AcknowledgedResult(result) => Ok(result),
        _ => Err(unexpected_response()),
    }
}

pub async fn plan_harness_session_close(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    plan_id: String,
    session_id: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let runtime = runtime.clone();
    let exists = runtime.require_plan_session_if_present(&user_id, &plan_id, &session_id)?;
    if !exists {
        return Ok(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(session_id),
        });
    }
    let response = runtime
        .request_if_running(
            &user_id,
            HarnessRequest::SessionCloseRequest(SessionCloseRequest {
                op: "session.close".into(),
                session_id: session_id.clone(),
            }),
        )
        .await?;
    if let Some(result) = response {
        match result? {
            HarnessResponse::AcknowledgedResult(_) => {}
            _ => return Err(unexpected_response()),
        }
    }
    runtime.audit_plan_session(&session_id).await;
    runtime.remove_plan_session(&session_id);
    runtime.forget_session(&session_id);
    Ok(AcknowledgedResult {
        op: "acknowledged".into(),
        session_id: Some(session_id),
    })
}
