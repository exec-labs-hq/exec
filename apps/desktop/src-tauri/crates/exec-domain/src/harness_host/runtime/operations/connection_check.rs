//! Live end-to-end connection ping for Settings > Agents.
//!
//! Runs a short-lived, zero-tool (`tool_free_output`) test request in an
//! isolated empty directory so Exec proves CLI launch, account auth, active
//! billing/subscription, and model inference before marking an agent ready.

use std::sync::Arc;
use std::time::Instant;

use serde::Serialize;

use super::super::*;
use super::connection_check_classify::classify_human_connection_failure;
#[path = "connection_check_cleanup.rs"]
pub(in crate::harness_host::runtime) mod cleanup;
#[path = "connection_check_ping.rs"]
mod ping;
use ping::run_live_ping;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HarnessConnectionCheck {
    pub harness_id: String,
    pub status: &'static str,
    pub ok: bool,
    pub headline: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggested_action: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_used: Option<String>,
    pub latency_ms: u64,
    pub checked_at_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessVerifyConnectionResult {
    pub check: HarnessConnectionCheck,
    pub inventory: InventoryResult,
}

pub async fn harness_verify_connection(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: String,
    enable_on_success: bool,
) -> Result<HarnessVerifyConnectionResult, ServiceError> {
    validate_configuration_ids(&harness_id, "connection_check")?;
    let started = Instant::now();
    let initial_inventory =
        refresh_inventory(runtime.clone(), user_id.clone(), Some(harness_id.clone())).await?;
    let item = initial_inventory
        .items
        .iter()
        .find(|entry| entry.harness_id.0 == harness_id)
        .cloned()
        .ok_or_else(|| {
            ServiceError::new(
                "invalid_harness_setting",
                "Choose a supported coding agent.",
                false,
            )
        })?;

    let display_name = item.display_name.clone();
    let has_api_key = item
        .configuration
        .iter()
        .any(|target| target.kind == protocol::HarnessConfigurationTargetKind::ApiKey);
    let elapsed_ms = started.elapsed().as_millis() as u64;
    if !item.detected || item.readiness == protocol::HarnessReadiness::NotInstalled {
        let check = classify_human_connection_failure(
            &harness_id,
            &display_name,
            "not_installed",
            "",
            has_api_key,
            elapsed_ms,
        );
        return Ok(HarnessVerifyConnectionResult {
            check,
            inventory: initial_inventory,
        });
    }
    if item.readiness == protocol::HarnessReadiness::Incompatible {
        let message = item.readiness_detail.clone().unwrap_or_else(|| {
            format!("Install the latest version of {display_name}, then try again.")
        });
        let check = HarnessConnectionCheck {
            harness_id,
            status: "configuration_error",
            ok: false,
            headline: format!("Update {display_name} to continue"),
            message,
            suggested_action: Some("retry"),
            model_used: None,
            latency_ms: elapsed_ms,
            checked_at_ms: chrono::Utc::now().timestamp_millis(),
        };
        return Ok(HarnessVerifyConnectionResult {
            check,
            inventory: initial_inventory,
        });
    }

    let check = run_live_ping(
        runtime.clone(),
        &user_id,
        &harness_id,
        &display_name,
        has_api_key,
        started,
    )
    .await?;

    if check.ok && enable_on_success {
        let (store, store_user, store_harness) =
            (runtime.store.clone(), user_id.clone(), harness_id.clone());
        tokio::task::spawn_blocking(move || {
            store
                .set_harness_enabled(
                    &store_user,
                    &store_harness,
                    true,
                    chrono::Utc::now().timestamp(),
                )
                .map_err(|_| {
                    ServiceError::new(
                        "workspace_unavailable",
                        "The local workspace is unavailable.",
                        true,
                    )
                })
        })
        .await
        .map_err(|_| ServiceError::internal())??;
    }

    let updated_inventory = refresh_inventory(runtime, user_id, Some(harness_id)).await?;
    Ok(HarnessVerifyConnectionResult {
        check,
        inventory: updated_inventory,
    })
}
