//! settings operation bodies.

use super::super::*;

pub async fn harness_set_enabled(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: String,
    enabled: bool,
) -> Result<InventoryResult, ServiceError> {
    validate_configuration_ids(&harness_id, "enablement")?;
    let runtime = runtime.clone();
    let inventory =
        refresh_inventory(runtime.clone(), user_id.clone(), Some(harness_id.clone())).await?;
    if enabled {
        let ready = inventory.items.iter().any(|item| {
            item.harness_id.0 == harness_id
                && item.detected
                && item.readiness == super::super::protocol::HarnessReadiness::Ready
        });
        if !ready {
            return Err(ServiceError::new(
                "harness_unavailable",
                "Finish setting up this coding agent before enabling it.",
                true,
            ));
        }
    }
    let store = runtime.store.clone();
    let store_user_id = user_id.clone();
    let store_harness_id = harness_id.clone();
    tokio::task::spawn_blocking(move || {
        store
            .set_harness_enabled(
                &store_user_id,
                &store_harness_id,
                enabled,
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
    refresh_inventory(runtime, user_id, Some(harness_id)).await
}

pub async fn harness_set_executable_path(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: String,
    target_id: String,
    executable_path: Option<String>,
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
    if target.kind != HarnessConfigurationTargetKind::ExecutablePath {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot change its executable.",
            false,
        ));
    }

    let validated_path = executable_path
        .as_deref()
        .map(validate_executable_path)
        .transpose()?;
    let store = runtime.store.clone();
    let store_user_id = user_id.clone();
    let store_harness_id = harness_id.clone();
    tokio::task::spawn_blocking(move || {
        store
            .set_harness_executable_path(
                &store_user_id,
                &store_harness_id,
                validated_path.as_deref(),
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

    let restart_runtime = runtime.clone();
    tokio::task::spawn_blocking(move || restart_runtime.restart())
        .await
        .map_err(|_| ServiceError::internal())?;
    refresh_inventory(runtime, user_id, Some(harness_id)).await
}

pub async fn harness_configuration_path(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: String,
    target_id: String,
) -> Result<PathBuf, ServiceError> {
    validate_configuration_ids(&harness_id, &target_id)?;
    let target = probe_configuration(runtime.clone(), user_id, harness_id, target_id).await?;
    if target.kind != HarnessConfigurationTargetKind::File {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot be opened.",
            false,
        ));
    }
    let location = target.location.ok_or_else(|| {
        ServiceError::new(
            "harness_setting_unavailable",
            "This coding agent did not provide a configuration location.",
            true,
        )
    })?;
    Ok(PathBuf::from(location))
}

/// Resolves the path to actually reveal for a harness configuration.
///
/// The location is scoped to the user's home so a coding agent can never point
/// Exec at an arbitrary place on disk, and when the file has not been written
/// yet we fall back to its parent directory so the user still lands somewhere
/// useful. This is pure path logic so the desktop only has to open the result.
pub fn resolve_configuration_open_target(
    path: PathBuf,
    home: &std::path::Path,
) -> Result<PathBuf, ServiceError> {
    if !path.is_absolute() || !path.starts_with(home) {
        return Err(configuration_unavailable());
    }
    if path.exists() {
        return Ok(path);
    }
    path.parent()
        .map(std::path::Path::to_path_buf)
        .ok_or_else(configuration_unavailable)
}

fn configuration_unavailable() -> ServiceError {
    ServiceError::new(
        "harness_setting_unavailable",
        "This coding agent configuration is unavailable.",
        true,
    )
}

#[cfg(test)]
mod resolve_open_target_tests {
    use super::resolve_configuration_open_target;
    use std::path::PathBuf;

    #[test]
    fn rejects_paths_outside_home() {
        let home = PathBuf::from("/Users/example");
        let error = resolve_configuration_open_target(PathBuf::from("/etc/passwd"), &home)
            .expect_err("a path outside home must be rejected");
        assert_eq!(error.code, "harness_setting_unavailable");
    }

    #[test]
    fn rejects_relative_paths() {
        let home = PathBuf::from("/Users/example");
        assert!(
            resolve_configuration_open_target(PathBuf::from(".codex/config.toml"), &home).is_err()
        );
    }

    #[test]
    fn falls_back_to_parent_when_file_is_absent() {
        let temp = std::env::temp_dir().join(format!("exec-open-target-{}", std::process::id()));
        let nested = temp.join("agent");
        std::fs::create_dir_all(&nested).expect("create nested dir");
        let missing_file = nested.join("config.toml");
        let resolved = resolve_configuration_open_target(missing_file, &temp)
            .expect("an absent file under home resolves to its parent");
        assert_eq!(resolved, nested);
        std::fs::remove_dir_all(&temp).ok();
    }

    #[test]
    fn returns_the_file_when_present() {
        let temp = std::env::temp_dir().join(format!("exec-open-present-{}", std::process::id()));
        std::fs::create_dir_all(&temp).expect("create dir");
        let file = temp.join("config.toml");
        std::fs::write(&file, "x").expect("write file");
        let resolved = resolve_configuration_open_target(file.clone(), &temp)
            .expect("an existing file under home resolves to itself");
        assert_eq!(resolved, file);
        std::fs::remove_dir_all(&temp).ok();
    }
}
