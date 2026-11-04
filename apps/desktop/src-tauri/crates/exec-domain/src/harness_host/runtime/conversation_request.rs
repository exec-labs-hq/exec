//! Stable project creation retries share ordinary managed startup and resume.

use super::conversation_create::mark_user_mcp_owner;
use super::conversation_start::{
    close_failed_startup, start_bound_conversation, ConversationStart,
};
use super::*;

#[allow(clippy::too_many_arguments)]
pub async fn create_requested_conversation(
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
    validate_harness_selection(&harness_id, model_id.as_deref())?;
    if Uuid::parse_str(&conversation_id)
        .ok()
        .map(|id| id.to_string())
        .as_deref()
        != Some(&conversation_id)
    {
        return Err(ServiceError::new(
            "invalid_request",
            "This chat request is invalid. Start a new chat.",
            false,
        ));
    }
    let gate = runtime.attachment_gate(&user_id, &conversation_id);
    let _preparing = gate.lock().await;
    let admission = runtime.admit_thread_execution(&user_id, &thread_id).await;
    let scope = owned_execution_scope(
        runtime.store.clone(),
        tasks.clone(),
        user_id.clone(),
        thread_id.clone(),
    )
    .await?;
    if !scope.is_repository_thread {
        return Err(ledger_error(LedgerError::NotOwned));
    }
    let store = runtime.store.clone();
    let (u, t, h, m, c, p) = (
        user_id.clone(),
        thread_id.clone(),
        harness_id.clone(),
        model_id.clone(),
        conversation_id.clone(),
        planning_request.clone(),
    );
    let mark_owner = user_mcp_caller.as_ref().is_some_and(UserMcpCaller::valid);
    let binding = run_ledger(move || {
        let (binding, created) = store.reserve_conversation_creation(
            NewConversationBinding {
                id: &c,
                thread_id: &t,
                user_id: &u,
                title: "New chat",
                title_source: "generated",
                harness_id: &h,
                selected_model_id: m.as_deref(),
                adapter_version: None,
                transcript_protocol: "v2",
                now: chrono::Utc::now().timestamp(),
            },
            p.as_deref(),
        )?;
        if created && mark_owner {
            mark_user_mcp_owner(&store, &u, &c)?;
        }
        Ok(binding)
    })
    .await?;
    if binding.native_session_id.is_some() {
        drop(admission);
        return resume_harness_session(runtime, tasks, user_id, conversation_id, user_mcp_caller)
            .await;
    }
    if runtime
        .current_session_ids(&user_id)?
        .iter()
        .any(|id| id == &conversation_id)
    {
        let known_ready = match &*runtime.state.lock().unwrap() {
            RuntimeState::Running {
                user_id: owner,
                bridge,
            } if owner == &user_id => bridge.durable_ready(&conversation_id),
            _ => None,
        };
        if let Some(ready) = known_ready.filter(|_| binding.state != "failed") {
            return Ok(ready);
        }
        if binding.state != "failed" {
            return Err(ServiceError::new(
                "harness_starting",
                "This chat is still starting. Try again shortly.",
                true,
            ));
        }
    }
    // Core may still own a pre-ready startup that is absent from ready IDs.
    // Failed creation is retryable only after that owner confirms cleanup.
    if binding.state == "failed" {
        close_failed_startup(&runtime, &user_id, &conversation_id).await?;
    }
    start_bound_conversation(
        runtime,
        scope,
        ConversationStart {
            user_id,
            thread_id,
            harness_id,
            model_id,
            title: "New chat".into(),
            conversation_id,
            planning_request,
            capability: None,
            user_mcp_caller,
        },
    )
    .await
}
