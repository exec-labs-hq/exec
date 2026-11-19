//! Change a personal bot's execution engine without replacing its conversation.
use super::super::*;
use crate::store::tasks::PersonalIdentityResult;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PersonalEngineUpdate {
    pub conversation_id: String,
    pub harness_id: String,
    pub model_id: Option<String>,
}

pub async fn update(
    runtime: Arc<HarnessHostRuntime>,
    user: String,
    request: PersonalEngineUpdate,
) -> Result<PersonalIdentityResult, ServiceError> {
    validate_harness_selection(&request.harness_id, request.model_id.as_deref())?;
    let gate = runtime.attachment_gate(&user, &request.conversation_id);
    let _attachment = gate.lock().await;
    let (store, owner, id) = (
        runtime.store.clone(),
        user.clone(),
        request.conversation_id.clone(),
    );
    let current = tokio::task::spawn_blocking(move || store.personal_identity(&owner, &id))
        .await
        .map_err(|_| ServiceError::internal())?;
    let current = match current {
        Ok(current) => current,
        Err(error) => return Ok(error.into()),
    };
    if current.harness_id == request.harness_id && current.model_id == request.model_id {
        return Ok(Ok(current).into());
    }
    let _admission = runtime
        .admit_thread_execution(&user, &current.scope_id)
        .await;
    // The same slot gates sends. A switch cannot close an engine with accepted paid work.
    let _claim = runtime
        .claim_send(&user, &request.conversation_id)
        .await
        .map_err(|error| {
            if error.code != "conversation_busy" {
                return error;
            }
            ServiceError::new(
                "bot_busy",
                "This bot is working. Wait for it to finish before changing its agent or model.",
                true,
            )
        })?;
    // An interrupted Host epoch may leave delivery unsettled. Finish or Stop must settle that
    // durable turn before an explicit engine change can authorize different work.
    let (store, id) = (runtime.store.clone(), request.conversation_id.clone());
    if run_ledger(move || store.latest_open_turn_id(&id))
        .await?
        .is_some()
    {
        return Err(ServiceError::new(
            "bot_busy",
            "Finish or stop this bot's current task before changing its agent or model.",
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
    tokio::task::spawn_blocking(move || {
        store
            .update_personal_engine(
                &user,
                &request.conversation_id,
                &request.harness_id,
                request.model_id.as_deref(),
            )
            .into()
    })
    .await
    .map_err(|_| ServiceError::internal())
}

#[cfg(test)]
#[path = "personal_engine_tests.rs"]
mod tests;
