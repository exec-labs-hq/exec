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
    let _attachment = personal_attachment(&runtime, &user_id, &conversation_id).await?;
    close_attached_conversation(runtime, user_id, conversation_id).await
}

pub(super) async fn personal_attachment(
    runtime: &Arc<HarnessHostRuntime>,
    user: &str,
    conversation: &str,
) -> Result<Option<tokio::sync::OwnedMutexGuard<()>>, ServiceError> {
    if owns_personal_attachment(runtime, user, conversation).await? {
        runtime
            .admit_conversation_attachment(user, conversation)
            .await
            .map(Some)
    } else {
        Ok(None)
    }
}

async fn owns_personal_attachment(
    runtime: &Arc<HarnessHostRuntime>,
    user: &str,
    conversation: &str,
) -> Result<bool, ServiceError> {
    let (store, user, conversation) = (
        runtime.store.clone(),
        user.to_owned(),
        conversation.to_owned(),
    );
    run_ledger(move || {
        store.lock_connection().map_err(LedgerError::Database)?.query_row(
            "SELECT EXISTS(SELECT 1 FROM conversations child
             JOIN threads thread ON thread.id=child.thread_id AND thread.user_id=child.user_id
             JOIN runs run ON run.thread_id=thread.id AND run.user_id=child.user_id
             JOIN conversations parent ON parent.id=run.parent_conversation_id
               AND parent.user_id=run.user_id AND parent.thread_id=thread.id
             WHERE child.user_id=?1 AND child.id=?2 AND parent.purpose='personal'
               AND thread.kind='task' AND thread.repository_id IS NULL AND thread.branch='' AND thread.loop_id IS NULL
               AND run.trigger='chat' AND run.repository_id IS NULL AND run.loop_id IS NULL
               AND (child.id=parent.id OR EXISTS(SELECT 1 FROM orchestration_worker_attempts attempt
                 JOIN orchestration_workers worker ON worker.id=attempt.worker_id AND worker.run_id=run.id
                 WHERE attempt.child_conversation_id=child.id AND worker.parent_worker_id IS NOT NULL)))",
            (user, conversation), |row| row.get(0),
        ).map_err(Into::into)
    }).await
}

/// Cleanup while the caller still owns this conversation's attachment admission.
pub async fn close_conversation_after_attachment(
    runtime: Arc<HarnessHostRuntime>,
    user: String,
    conversation: String,
    _attachment: &tokio::sync::OwnedMutexGuard<()>,
) -> Result<AcknowledgedResult, ServiceError> {
    close_attached_conversation(runtime, user, conversation).await
}

async fn close_attached_conversation(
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
        runtime.request_session_close(&user_id, &conversation_id),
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
            if result.session_id.as_deref() == Some(conversation_id.as_str()) =>
        {
            result
        }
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
        // This caller already owns thread WRITE. Never wait on an attachment
        // whose create/resume may itself be waiting for that thread's READ.
        let _attachment = if owns_personal_attachment(&runtime, &user_id, &conversation_id).await? {
            Some(
                runtime
                    .attachment_gate(&user_id, &conversation_id)
                    .try_lock_owned()
                    .map_err(|_| {
                        ServiceError::new(
                            "task_archive_pending",
                            "This task is still stopping. Try again.",
                            true,
                        )
                    })?,
            )
        } else {
            None
        };
        close_attached_conversation(runtime.clone(), user_id.clone(), conversation_id).await?;
    }
    Ok(())
}
