//! Bounded programmatic text dispatch through the ordinary conversation path.

use super::*;

/// Send one bounded prompt into a managed conversation and record the user turn.
///
/// This is the programmatic send. It is deliberately the same path an
/// ordinary message takes - connect, admit under the thread lease, write the
/// durable user turn, then dispatch - minus the composer-only concerns
/// (attachments, continuation tickets, pasted files) a programmatic task never has.
/// Keeping it on this path is why a worker's first message appears in its
/// transcript exactly like any other, and why a failed dispatch never records a
/// task the coding agent did not receive.
///
/// `origin` records who wrote `text`. A person's own words are `HumanProvided`; what
/// Exec writes on an agent's behalf (a swarm brief, a reminder, another agent's
/// result) is `SystemGenerated`, so it is never taken for something the person said.
pub async fn send_conversation_text(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    text: String,
    origin: ContentOrigin,
    effort: Option<String>,
) -> Result<(), ServiceError> {
    if text.trim().is_empty() || text.len() > crate::store::ledger::MAX_TEXT_BYTES {
        return Err(ServiceError::new(
            "task_too_large",
            "This task is too large to send as one message.",
            false,
        ));
    }
    validate_effort(effort.as_deref())?;
    let _ = &tasks;
    ensure_harness_session_connected(
        runtime.clone(),
        tasks,
        user_id.clone(),
        conversation_id.clone(),
        None,
    )
    .await?;
    require_writable_transcript(&runtime)?;
    let (binding, _admission) =
        active_binding_with_admission(&runtime, &user_id, &conversation_id).await?;
    let _claim = runtime.claim_send(&user_id, &conversation_id).await?;

    send_bound_text(
        runtime,
        user_id,
        conversation_id,
        text,
        origin,
        effort,
        binding,
    )
    .await
}

/// Initial delivery already owns attachment and thread admissions. Do not reconnect
/// or reacquire the thread read lock behind an archive writer waiting on that lock.
pub async fn send_admitted_conversation_text(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
    text: String,
    effort: Option<String>,
    _admission: &OwnedRwLockReadGuard<()>,
) -> Result<(), ServiceError> {
    if text.trim().is_empty() || text.len() > crate::store::ledger::MAX_TEXT_BYTES {
        return Err(ServiceError::new(
            "task_too_large",
            "This task is too large to send as one message.",
            false,
        ));
    }
    validate_effort(effort.as_deref())?;
    require_writable_transcript(&runtime)?;
    let store = runtime.store.clone();
    let (user, conversation) = (user_id.clone(), conversation_id.clone());
    let binding = run_ledger(move || {
        store
            .active_conversation_binding(&user, &conversation)?
            .ok_or(LedgerError::UnknownConversation)
    })
    .await?;
    send_bound_text(
        runtime,
        user_id,
        conversation_id,
        text,
        ContentOrigin::SystemGenerated,
        effort,
        binding,
    )
    .await
}

async fn send_bound_text(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
    text: String,
    origin: ContentOrigin,
    effort: Option<String>,
    binding: ConversationBinding,
) -> Result<(), ServiceError> {
    let item_id = Uuid::new_v4().to_string();
    let turn_id = Uuid::new_v4().to_string();
    let append_store = runtime.store.clone();
    let append_user_id = user_id.clone();
    let append_conversation_id = conversation_id.clone();
    let append_text = text.clone();
    let append_harness_id = binding.harness_id.clone();
    let append_model_id = binding.selected_model_id.clone();
    let append_adapter_version = binding.adapter_version.clone();
    let append_turn_id = turn_id.clone();
    let append_item_id = item_id.clone();
    let rights_basis = match origin {
        ContentOrigin::HumanProvided => "user_authored",
        _ => "exec_generated",
    };
    run_ledger(move || {
        let now = chrono::Utc::now().timestamp();
        append_store.begin_user_turn_with_attachments(
            BeginUserTurn {
                item: AppendItem {
                    id: &append_item_id,
                    conversation_id: &append_conversation_id,
                    user_id: &append_user_id,
                    source: ItemSource::User,
                    kind: ItemKind::UserMessage,
                    native_event_id: None,
                    turn_id: None,
                    parent_item_id: None,
                    content_origin: origin,
                    rights_basis,
                    text_content: Some(&append_text),
                    payload_json: None,
                    now,
                },
                turn: NewTurn {
                    id: &append_turn_id,
                    conversation_id: &append_conversation_id,
                    user_item_id: &append_item_id,
                    native_turn_id: None,
                    harness_id: &append_harness_id,
                    model_id: append_model_id.as_deref(),
                    adapter_version: append_adapter_version.as_deref(),
                    now,
                },
            },
            &[],
        )?;
        Ok(())
    })
    .await?;

    let response = runtime
        .clone()
        .request(
            user_id,
            HarnessRequest::SessionSendRequest(SessionSendRequest {
                exec_turn_id: turn_id.clone(),
                op: "session.send".into(),
                session_id: conversation_id,
                text,
                effort,
            }),
        )
        .await;
    match response {
        Ok(HarnessResponse::AcknowledgedResult(_)) => Ok(()),
        Ok(_) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(unexpected_response())
        }
        Err(error) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(error)
        }
    }
}
