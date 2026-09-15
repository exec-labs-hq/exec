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
    let executable = {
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
        paths
            .get(&harness_id)
            .cloned()
            .unwrap_or_else(|| harness_id.clone())
    };
    let args: Vec<OsString> = match harness_id.as_str() {
        // Device auth is Codex's own browser flow. No provider credential is
        // sent through Exec or persisted by Exec.
        "codex" => vec!["login".into(), "--device-auth".into()],
        _ => {
            return Err(ServiceError::new(
                "harness_setting_unavailable",
                "This coding agent does not support sign-in from Exec yet.",
                false,
            ))
        }
    };
    tokio::spawn(async move {
        let _ = crate::operation::process::run(
            crate::operation::process::ProcessSpec::new(
                executable,
                crate::operation::policy::HARNESS_AUTH,
            )
            .args(args)
            .output_limit_bytes(64 * 1024),
            None,
        )
        .await;
    });
    Ok(())
}
