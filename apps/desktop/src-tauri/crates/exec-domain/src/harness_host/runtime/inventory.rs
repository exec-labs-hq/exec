//! Harness inventory retrieval and durable display-label caching.

use super::*;

/// Cache the human labels a reachable coding agent just reported.
///
/// Saved conversations outlive an agent's availability. Persisting the labels
/// while the agent is reachable is what lets the Conversations list keep saying
/// `Codex - GPT-5.6` after that agent is signed out, offline, or uninstalled,
/// instead of exposing an internal identifier.
///
/// Labels are scoped to the account that observed them, because an adapter may
/// report account-specific model aliases or deployment names.
///
/// This is best effort by design: a label cache miss must never fail the
/// inventory or model request a person is actually waiting on.
pub(crate) async fn remember_display_labels(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    entries: &[(String, Option<String>, Vec<HarnessModel>)],
) {
    let mut owned: Vec<(String, Option<String>, String)> = Vec::new();
    for (harness_id, display_name, models) in entries {
        if let Some(display_name) = display_name {
            owned.push((harness_id.clone(), None, display_name.clone()));
        }
        for model in models {
            owned.push((
                harness_id.clone(),
                Some(model.id.clone()),
                model.display_name.clone(),
            ));
        }
    }
    if owned.is_empty() {
        return;
    }
    let store = runtime.store.clone();
    let user_id = user_id.to_string();
    let now = chrono::Utc::now().timestamp();
    let _ = tokio::task::spawn_blocking(move || {
        let labels: Vec<HarnessDisplayLabel<'_>> = owned
            .iter()
            .map(|(harness_id, model_id, display_name)| HarnessDisplayLabel {
                harness_id,
                model_id: model_id.as_deref(),
                display_name,
            })
            .collect();
        store.record_harness_display_labels(&user_id, &labels, now)
    })
    .await;
}

pub(crate) async fn refresh_inventory(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::InventoryRefreshRequest(InventoryRefreshRequest {
                harness_id: harness_id.map(HarnessId),
                op: "inventory.refresh".into(),
            }),
        )
        .await?;
    match response {
        HarnessResponse::InventoryResult(mut result) => {
            let store = runtime.store.clone();
            let label_user_id = user_id.clone();
            let enabled = tokio::task::spawn_blocking(move || {
                store.enabled_harness_ids(&user_id).map_err(|_| {
                    ServiceError::new(
                        "workspace_unavailable",
                        "The local workspace is unavailable.",
                        true,
                    )
                })
            })
            .await
            .map_err(|_| ServiceError::internal())??;
            for item in &mut result.items {
                item.enabled = Some(enabled.contains(&item.harness_id.0));
            }
            let labels: Vec<(String, Option<String>, Vec<HarnessModel>)> = result
                .items
                .iter()
                .map(|item| {
                    (
                        item.harness_id.0.clone(),
                        Some(item.display_name.clone()),
                        item.models.clone(),
                    )
                })
                .collect();
            remember_display_labels(&runtime, &label_user_id, &labels).await;
            Ok(result)
        }
        _ => Err(ServiceError::new(
            "harness_unavailable",
            "Coding agents did not return their availability.",
            true,
        )),
    }
}
