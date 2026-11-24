//! discovery operation bodies.

use super::super::*;

pub async fn harness_inventory(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    refresh_inventory(runtime.clone(), user_id, harness_id).await
}

/// Whether a saved Memory writer route may run a promoted agent that has no
/// managed opt-in, because it was visible as a curated agent before. Read only,
/// scoped to that one writer, and false when the preference cannot be read.
pub async fn promoted_writer_permitted(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: String,
) -> bool {
    let store = runtime.store.clone();
    tokio::task::spawn_blocking(move || {
        let spellings: &[&str] = if harness_id == "antigravity" || harness_id == "antigravity_cli" {
            &["antigravity", "antigravity_cli"]
        } else {
            &[harness_id.as_str()]
        };
        let explicit = spellings
            .iter()
            .map(|id| store.harness_enablement(&user_id, id))
            .collect::<Result<Vec<_>, _>>()
            .ok()?;
        let enabled_ids = store.enabled_harness_ids(&user_id).ok()?;
        Some(
            crate::agent_sessions::integrations::promoted_writer_permitted(
                &explicit,
                &enabled_ids,
                &harness_id,
            ),
        )
    })
    .await
    .ok()
    .flatten()
    .unwrap_or(false)
}

pub async fn harness_models(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    thread_id: String,
    harness_id: String,
) -> Result<ModelsListResult, ServiceError> {
    validate_harness_selection(&harness_id, None)?;
    let scope = owned_execution_scope(
        runtime.store.clone(),
        tasks.clone(),
        user_id.clone(),
        thread_id.clone(),
    )
    .await?;
    request_models(
        runtime,
        user_id,
        harness_id,
        thread_id,
        scope.working_directory,
    )
    .await
}

/// Model discovery before any bot or Project is chosen. It reads the catalog from a private,
/// empty folder, so it needs no thread and works on a first run.
pub async fn harness_models_unscoped(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    harness_id: String,
) -> Result<ModelsListResult, ServiceError> {
    validate_harness_selection(&harness_id, None)?;
    let directory = tokio::task::spawn_blocking(move || tasks.model_discovery_directory())
        .await
        .map_err(|_| ServiceError::internal())?
        .map_err(|_| ServiceError::internal())?;
    request_models(
        runtime,
        user_id,
        harness_id,
        "model-discovery".to_string(),
        directory.to_string_lossy().into_owned(),
    )
    .await
}

async fn request_models(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: String,
    thread_id: String,
    worktree_path: String,
) -> Result<ModelsListResult, ServiceError> {
    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::ModelsListRequest(ModelsListRequest {
                harness_id: HarnessId(harness_id),
                op: "models.list".into(),
                thread_id,
                worktree_path,
            }),
        )
        .await?;
    match response {
        HarnessResponse::ModelsListResult(result) => {
            remember_display_labels(
                &runtime,
                &user_id,
                &[(result.harness_id.0.clone(), None, result.models.clone())],
            )
            .await;
            Ok(result)
        }
        _ => Err(ServiceError::new(
            "harness_unavailable",
            "The coding agent did not return its models.",
            true,
        )),
    }
}

/// Model discovery before a Loop has a workspace. Authority stays in the owned Project row.
pub async fn harness_models_for_repository(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    repository_id: String,
    harness_id: String,
) -> Result<ModelsListResult, ServiceError> {
    validate_harness_selection(&harness_id, None)?;
    let repository = runtime
        .store
        .repository(&user_id, &repository_id)
        .map_err(|_| ServiceError::new("storage_unavailable", "Couldn't load this Project.", true))?
        .ok_or_else(|| {
            ServiceError::new(
                "repository_unavailable",
                "This Project is unavailable.",
                false,
            )
        })?;
    if !std::path::Path::new(&repository.path).is_dir() {
        return Err(ServiceError::new(
            "repository_unavailable",
            "This Project is not on this computer.",
            false,
        ));
    }
    request_models(
        runtime,
        user_id,
        harness_id,
        format!("repository:{repository_id}"),
        repository.path,
    )
    .await
}
