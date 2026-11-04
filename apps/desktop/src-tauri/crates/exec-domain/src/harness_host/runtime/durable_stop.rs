//! Close an owned durable stop even after its workspace is tombstoned.
use super::*;

pub async fn close_conversation_for_durable_stop(
    runtime: Arc<HarnessHostRuntime>,
    user: String,
    conversation: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let _attachment = super::archive::personal_attachment(&runtime, &user, &conversation).await?;
    let acknowledgement =
        acknowledge_attached_stop(runtime.clone(), user.clone(), conversation.clone()).await?;
    let store = runtime.store.clone();
    run_ledger(move || {
        store
            .complete_owned_conversation_stop(&user, &conversation, chrono::Utc::now().timestamp())
            .map_err(LedgerError::Database)
    })
    .await?;
    Ok(acknowledgement)
}

/// Returns only actual native acknowledgement (or known host absence). The
/// session stop service records that proof before retryable database cleanup.
pub async fn acknowledge_conversation_for_durable_stop(
    runtime: Arc<HarnessHostRuntime>,
    user: String,
    conversation: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let _attachment = super::archive::personal_attachment(&runtime, &user, &conversation).await?;
    acknowledge_attached_stop(runtime, user, conversation).await
}

async fn acknowledge_attached_stop(
    runtime: Arc<HarnessHostRuntime>,
    user: String,
    conversation: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let store = runtime.store.clone();
    let owner = user.clone();
    let id = conversation.clone();
    run_ledger(move || {
        if store
            .pending_owned_conversation_stop(&owner, &id)
            .map_err(LedgerError::Database)?
        {
            Ok(())
        } else {
            Err(LedgerError::UnknownConversation)
        }
    })
    .await?;
    let response = tokio::time::timeout(
        deadlines::HARNESS_NATIVE_DEADLINE,
        runtime.request_session_close(&user, &conversation),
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
        Some(Ok(HarnessResponse::AcknowledgedResult(result)))
            if result.session_id.as_deref() == Some(conversation.as_str()) =>
        {
            result
        }
        Some(Ok(HarnessResponse::AcknowledgedResult(_))) => return Err(unexpected_response()),
        Some(Ok(_)) => return Err(unexpected_response()),
        Some(Err(error)) => return Err(error),
        None => AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(conversation.clone()),
        },
    };
    runtime.forget_session(&conversation);
    Ok(acknowledgement)
}
