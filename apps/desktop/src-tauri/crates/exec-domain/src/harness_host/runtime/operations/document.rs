//! document operation bodies.

use super::super::*;

pub async fn document_harness_session_create(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
) -> Result<SessionReadyResult, ServiceError> {
    let runtime = runtime.clone();
    let worktree_path =
        owned_document_worktree(runtime.store.clone(), user_id.clone(), thread_id.clone()).await?;
    open_scoped_session(
        runtime,
        user_id,
        thread_id.clone(),
        // Distinct from the thread's chat scope on purpose: a document turn is
        // not part of the conversation a person is having in the same worktree,
        // and nothing should be able to confuse the two.
        format!("document:{thread_id}"),
        worktree_path,
        harness_id,
        model_id,
        ScopedSessionKind::Document,
        None,
    )
    .await
}

pub async fn document_harness_session_send(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    thread_id: String,
    session_id: String,
    text: String,
    effort: Option<String>,
) -> Result<AcknowledgedResult, ServiceError> {
    if text.trim().is_empty() {
        return Err(ServiceError::new(
            "empty_request",
            "Enter what you want changed before sending it.",
            false,
        ));
    }
    if text.len() > crate::store::ledger::MAX_TEXT_BYTES {
        return Err(ServiceError::new(
            "request_too_large",
            "This request is too large to send as one message.",
            false,
        ));
    }
    let runtime = runtime.clone();
    validate_effort(effort.as_deref())?;
    send_scoped_session_text_with_effort(runtime, user_id, &thread_id, &session_id, text, effort)
        .await?;
    Ok(AcknowledgedResult {
        op: "acknowledged".into(),
        session_id: Some(session_id),
    })
}

pub async fn document_harness_session_close(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    thread_id: String,
    session_id: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let runtime = runtime.clone();
    let exists = runtime.require_scoped_session_if_present(&user_id, &thread_id, &session_id)?;
    if exists {
        close_scoped_session(runtime, &user_id, &session_id).await?;
    }
    Ok(AcknowledgedResult {
        op: "acknowledged".into(),
        session_id: Some(session_id),
    })
}
