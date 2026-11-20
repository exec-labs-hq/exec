//! Personal creation reuses the ordinary managed conversation start and resume paths.

use super::conversation_start::{
    close_failed_startup, start_bound_conversation, ConversationStart,
};
use super::*;

/// A retry carries the same canonical UUID as its durable conversation and Task thread.
#[allow(clippy::too_many_arguments)]
pub async fn create_personal_conversation(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    source_thread_id: String,
    harness_id: String,
    model_id: Option<String>,
    conversation_id: String,
) -> Result<SessionReadyResult, ServiceError> {
    validate_harness_selection(&harness_id, model_id.as_deref())?;
    let parsed = Uuid::parse_str(&conversation_id).map_err(|_| invalid_request())?;
    if parsed.to_string() != conversation_id {
        return Err(invalid_request());
    }
    let gate = runtime.attachment_gate(&user_id, &conversation_id);
    let _preparing = gate.lock().await;
    let binding_store = runtime.store.clone();
    let binding_tasks = tasks.clone();
    let (binding_user, binding_source, binding_harness, binding_model, binding_id) = (
        user_id.clone(),
        source_thread_id,
        harness_id.clone(),
        model_id.clone(),
        conversation_id.clone(),
    );
    let binding = run_ledger(move || {
        prepare_personal_binding(
            &binding_store,
            &binding_tasks,
            &binding_user,
            &binding_source,
            &binding_harness,
            binding_model.as_deref(),
            &binding_id,
        )
    })
    .await?;
    if binding.native_session_id.is_some() {
        // The existing resume path returns a reused live binding without replacing its secret.
        return resume_harness_session(runtime, tasks, user_id, conversation_id, None).await;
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
    // Initial-creation retries keep their request identity, but current native selection owns startup.
    let harness_id = binding.harness_id;
    let model_id = binding.selected_model_id;
    let title = binding.title;
    let thread_id = binding.thread_id;
    let _admission = runtime.admit_thread_execution(&user_id, &thread_id).await;
    let scope = owned_execution_scope(
        runtime.store.clone(),
        tasks,
        user_id.clone(),
        thread_id.clone(),
    )
    .await?;
    if binding.state == "failed" {
        let store = runtime.store.clone();
        let (u, t, c) = (user_id.clone(), thread_id.clone(), conversation_id.clone());
        run_ledger(move || {
            store
                .retry_unstarted_personal_control_run(
                    &u,
                    &t,
                    &c,
                    chrono::Utc::now().timestamp_millis(),
                )
                .map_err(LedgerError::Database)
        })
        .await?;
    }
    start_bound_conversation(
        runtime,
        scope,
        ConversationStart {
            user_id,
            thread_id,
            harness_id,
            model_id,
            title,
            conversation_id,
            planning_request: None,
            capability: None,
            user_mcp_caller: None,
        },
    )
    .await
}

fn prepare_personal_binding(
    store: &Store,
    tasks: &TaskService,
    user_id: &str,
    source_thread_id: &str,
    harness_id: &str,
    model_id: Option<&str>,
    conversation_id: &str,
) -> Result<ConversationBinding, LedgerError> {
    let binding = NewConversationBinding {
        id: conversation_id,
        thread_id: conversation_id,
        user_id,
        title: "New chat",
        title_source: "generated",
        harness_id,
        selected_model_id: model_id,
        adapter_version: None,
        transcript_protocol: "v2",
        now: chrono::Utc::now().timestamp(),
    };
    let map_error = |error: String| {
        if error == crate::store::creation_requests::CREATION_REQUEST_CONFLICT {
            LedgerError::CreationRequestConflict
        } else {
            LedgerError::Database(error)
        }
    };
    let profile = if store
        .personal_creation_retry(&binding)
        .map_err(map_error)?
        .is_none()
    {
        let source = store
            .thread(user_id, source_thread_id)
            .map_err(LedgerError::Database)?
            .ok_or(LedgerError::UnknownConversation)?;
        if source.kind != ThreadKind::Task || source.state != "active" {
            return Err(LedgerError::NotOwned);
        }
        store
            .personal_profile_for_scope(user_id, source_thread_id)
            .map_err(|_| LedgerError::NotOwned)?
    } else {
        None
    };
    tasks
        .create_personal_with_profile(store, binding, profile.as_ref())
        .map_err(map_error)?;
    store
        .active_conversation_binding(user_id, conversation_id)?
        .ok_or(LedgerError::UnknownConversation)
}

fn invalid_request() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "This chat request is invalid. Start a new chat.",
        false,
    )
}

#[cfg(test)]
#[path = "personal_conversation_tests.rs"]
mod tests;
