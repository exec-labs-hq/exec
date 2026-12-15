//! Change a project conversation's execution engine without replacing its conversation.
use super::super::*;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConversationEngineUpdate {
    pub conversation_id: String,
    pub harness_id: String,
    pub model_id: Option<String>,
}

pub async fn update(
    runtime: Arc<HarnessHostRuntime>,
    user: String,
    request: ConversationEngineUpdate,
) -> Result<ConversationBinding, ServiceError> {
    validate_harness_selection(&request.harness_id, request.model_id.as_deref())?;
    let gate = runtime.attachment_gate(&user, &request.conversation_id);
    let _attachment = gate.lock().await;
    let (store, owner, id) = (
        runtime.store.clone(),
        user.clone(),
        request.conversation_id.clone(),
    );
    let current = run_ledger(move || {
        store
            .active_conversation_binding(&owner, &id)?
            .ok_or(LedgerError::UnknownConversation)
    })
    .await?;
    if current.harness_id == request.harness_id
        && current.selected_model_id == request.model_id
        && current.native_session_id.is_some()
    {
        return Ok(current);
    }
    let _admission = runtime
        .admit_thread_execution(&user, &current.thread_id)
        .await;
    // The same slot gates sends. A switch cannot close an engine with accepted work.
    let _claim = runtime
        .claim_send(&user, &request.conversation_id)
        .await
        .map_err(|error| {
            if error.code != "conversation_busy" {
                return error;
            }
            ServiceError::new(
                "conversation_busy",
                "Wait for the current response to finish before changing the coding agent or model.",
                true,
            )
        })?;
    let (store, id) = (runtime.store.clone(), request.conversation_id.clone());
    if run_ledger(move || store.latest_open_turn_id(&id))
        .await?
        .is_some()
    {
        return Err(ServiceError::new(
            "conversation_busy",
            "Wait for the current response to finish before changing the coding agent or model.",
            true,
        ));
    }
    let inventory = refresh_inventory(
        runtime.clone(),
        user.clone(),
        Some(request.harness_id.clone()),
    )
    .await?;
    let available = inventory.items.iter().find(|item| {
        item.harness_id.0 == request.harness_id
            && item.detected
            && item.enabled == Some(true)
            && item.readiness == protocol::HarnessReadiness::Ready
    });
    let Some(available) = available else {
        return Err(ServiceError::new(
            "harness_unavailable",
            "Choose an available coding agent.",
            true,
        ));
    };
    if request.model_id.as_ref().is_some_and(|id| {
        !available.models.is_empty() && !available.models.iter().any(|model| &model.id == id)
    }) {
        return Err(ServiceError::new(
            "invalid_model",
            "Choose a model offered by the coding agent.",
            false,
        ));
    }
    // Correlated closure must finish before durable selection changes or a fresh adapter can attach.
    super::super::conversation_start::close_failed_startup(
        &runtime,
        &user,
        &request.conversation_id,
    )
    .await?;
    let store = runtime.store.clone();
    let now = chrono::Utc::now().timestamp();
    run_ledger(move || {
        store.update_conversation_engine(
            &user,
            &request.conversation_id,
            &request.harness_id,
            request.model_id.as_deref(),
            now,
        )
    })
    .await
}

#[cfg(test)]
#[path = "conversation_engine_tests.rs"]
mod tests;
