//! credentials operation bodies.

use super::super::*;

pub async fn harness_set_api_key(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: String,
    target_id: String,
    api_key: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    validate_configuration_ids(&harness_id, &target_id)?;
    let runtime = runtime.clone();
    let target = probe_configuration(
        runtime.clone(),
        user_id.clone(),
        harness_id.clone(),
        target_id,
    )
    .await?;
    if target.kind != HarnessConfigurationTargetKind::ApiKey || harness_id != "claude_code" {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot store an API key.",
            false,
        ));
    }
    let api_key = api_key.filter(|key| !key.is_empty());
    if api_key.as_deref().is_some_and(|key| key.len() > 16 * 1024) {
        return Err(ServiceError::new(
            "invalid_api_key",
            "This API key is too large.",
            false,
        ));
    }
    let secrets = runtime.secrets.clone();
    let keychain_user_id = user_id.clone();
    let keychain_harness_id = harness_id.clone();
    tokio::task::spawn_blocking(move || {
        secrets.set_harness_api_key(&keychain_user_id, &keychain_harness_id, api_key.as_deref())
    })
    .await
    .map_err(|_| ServiceError::internal())??;

    let restart_runtime = runtime.clone();
    tokio::task::spawn_blocking(move || restart_runtime.restart())
        .await
        .map_err(|_| ServiceError::internal())?;
    refresh_inventory(runtime, user_id, Some(harness_id)).await
}

pub async fn harness_start_sign_in(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: String,
    target_id: String,
) -> Result<(), ServiceError> {
    validate_configuration_ids(&harness_id, &target_id)?;
    let runtime = runtime.clone();
    let target = probe_configuration(
        runtime.clone(),
        user_id.clone(),
        harness_id.clone(),
        target_id,
    )
    .await?;
    if target.kind != HarnessConfigurationTargetKind::SignIn {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot start sign-in.",
            false,
        ));
    }
    let configured_override = {
        let store = runtime.store.clone();
        let paths = tokio::task::spawn_blocking(move || store.harness_executable_paths(&user_id))
            .await
            .map_err(|_| ServiceError::internal())?
            .map_err(|_| {
                ServiceError::new(
                    "workspace_unavailable",
                    "The local workspace is unavailable.",
                    true,
                )
            })?;
        paths.get(&harness_id).cloned()
    };
    super::sign_in_launcher::spawn_vendor_sign_in(&harness_id, configured_override.as_deref()).await
}
