//! Lazily attach an explicitly configured bot's first coding-agent session.
use super::conversation_start::{
    close_failed_startup, start_bound_conversation, ConversationStart,
};
use super::*;

/// Caller holds the conversation attachment gate and thread admission already.
pub(super) async fn start_if_unstarted(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user: String,
    conversation: String,
    binding: &ConversationBinding,
) -> Result<Option<SessionReadyResult>, ServiceError> {
    if binding.native_session_id.is_some() {
        return Ok(None);
    }
    let unstarted = binding.adapter_version.is_none()
        && matches!(binding.state.as_str(), "idle" | "creating" | "failed");
    if !unstarted && binding.state != "ready" {
        return Ok(None);
    }
    let store = runtime.store.clone();
    let (owner, id) = (user.clone(), conversation.clone());
    let configured = run_ledger(move || {
        let db = store.lock_connection().map_err(LedgerError::Database)?;
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?1 AND user_id=?2 \
            AND purpose='personal' AND (bot_engine_context_sequence IS NOT NULL OR \
            (bot_creation_hash IS NOT NULL \
            AND NOT EXISTS(SELECT 1 FROM conversation_turns WHERE conversation_id=?1))))",
            [&id, &owner],
            |row| row.get::<_, bool>(0),
        )
        .map_err(Into::into)
    })
    .await?;
    if !configured {
        return Ok(None);
    }
    if runtime
        .current_session_ids(&user)?
        .iter()
        .any(|id| id == &conversation)
    {
        let attached = match &*runtime.state.lock().map_err(|_| ServiceError::internal())? {
            RuntimeState::Running { user_id, bridge } if user_id == &user => {
                bridge.durable_ready(&conversation)
            }
            _ => None,
        };
        if let Some(mut ready) = attached.filter(|_| binding.state != "failed") {
            ensure_ready_binding(&ready, &conversation, &binding.harness_id)?;
            ready.reused = true;
            return Ok(Some(ready));
        }
        if binding.state != "failed" {
            return Err(ServiceError::new(
                "harness_starting",
                "This bot is still starting. Try again shortly.",
                true,
            ));
        }
    }
    // Each explicit engine selection attaches once. A lost nonpersistent attachment that was ready
    // remains unavailable until another explicit engine change, even before its first accepted turn.
    if !unstarted {
        return Ok(None);
    }
    if binding.state == "failed" {
        close_failed_startup(&runtime, &user, &conversation).await?;
        let store = runtime.store.clone();
        let (owner, thread, id) = (
            user.clone(),
            binding.thread_id.clone(),
            conversation.clone(),
        );
        run_ledger(move || {
            store
                .retry_unstarted_personal_control_run(
                    &owner,
                    &thread,
                    &id,
                    chrono::Utc::now().timestamp_millis(),
                )
                .map_err(LedgerError::Database)
        })
        .await?;
    }
    let scope = owned_execution_scope(
        runtime.store.clone(),
        tasks,
        user.clone(),
        binding.thread_id.clone(),
    )
    .await?;
    start_bound_conversation(
        runtime,
        scope,
        ConversationStart {
            user_id: user,
            thread_id: binding.thread_id.clone(),
            harness_id: binding.harness_id.clone(),
            model_id: binding.selected_model_id.clone(),
            title: binding.title.clone(),
            conversation_id: conversation,
            planning_request: None,
            capability: None,
            user_mcp_caller: None,
        },
    )
    .await
    .map(Some)
}
