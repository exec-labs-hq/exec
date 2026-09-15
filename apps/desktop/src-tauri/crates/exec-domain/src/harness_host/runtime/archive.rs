//! Conversation and thread cleanup before archival.

use super::*;

/// Close one owned native session and retire its local sequence state.
///
/// Closing is an explicit lifecycle action even when the remote process has
/// already disappeared, so the durable binding cannot remain writable or leak
/// its sequence guard entry after an intentional close.
pub async fn close_conversation_for_archive(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let owned_conversation_id = conversation_id.clone();
    run_ledger(move || {
        store
            .conversation_binding(&binding_user_id, &owned_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
            .map(|_| ())
    })
    .await?;

    let response = tokio::time::timeout(
        deadlines::HARNESS_NATIVE_DEADLINE,
        runtime.request_if_running(
            &user_id,
            HarnessRequest::SessionCloseRequest(SessionCloseRequest {
                op: "session.close".into(),
                session_id: conversation_id.clone(),
            }),
        ),
    )
    .await
    .map_err(|_| {
        ServiceError::new(
            HARNESS_TIMEOUT_CODE,
            "Exec stopped waiting for the coding agent. Try again.",
            true,
        )
    })?;

    let acknowledgement = match response? {
        Some(Ok(HarnessResponse::AcknowledgedResult(result))) => result,
        Some(Ok(_)) => return Err(unexpected_response()),
        Some(Err(error)) => return Err(error),
        None => AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(conversation_id.clone()),
        },
    };

    runtime.forget_session(&conversation_id);
    let store = runtime.store.clone();
    let closed_conversation_id = conversation_id;
    run_ledger(move || {
        store.set_conversation_state(
            &user_id,
            &closed_conversation_id,
            ConversationState::Closed,
            chrono::Utc::now().timestamp(),
        )
    })
    .await?;
    Ok(acknowledgement)
}

/// Stop every live coding session owned by an already-admitted archive target.
/// A failure is intentionally fail-closed: callers must keep the target intact
/// rather than remove a directory while an agent might still be using it.
pub async fn close_thread_sessions_for_archive(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    thread_id: String,
) -> Result<(), ServiceError> {
    let store = runtime.store.clone();
    let lookup_user_id = user_id.clone();
    let lookup_thread_id = thread_id;
    let conversation_ids =
        run_ledger(move || store.conversation_ids_for_thread(&lookup_user_id, &lookup_thread_id))
            .await?;
    for conversation_id in conversation_ids {
        close_conversation_for_archive(runtime.clone(), user_id.clone(), conversation_id).await?;
    }
    Ok(())
}
