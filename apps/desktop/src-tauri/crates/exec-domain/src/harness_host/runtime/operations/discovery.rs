//! discovery operation bodies.

use super::super::*;

pub async fn harness_inventory(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    harness_id: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    refresh_inventory(runtime.clone(), user_id, harness_id).await
}

pub async fn harness_models(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    thread_id: String,
    harness_id: String,
) -> Result<ModelsListResult, ServiceError> {
    validate_harness_selection(&harness_id, None)?;
    let runtime = runtime.clone();
    let scope = owned_execution_scope(
        runtime.store.clone(),
        tasks.clone(),
        user_id.clone(),
        thread_id.clone(),
    )
    .await?;
    let label_user_id = user_id.clone();
    let response = runtime
        .clone()
        .request(
            user_id,
            HarnessRequest::ModelsListRequest(ModelsListRequest {
                harness_id: HarnessId(harness_id),
                op: "models.list".into(),
                thread_id,
                worktree_path: scope.working_directory,
            }),
        )
        .await?;
    match response {
        HarnessResponse::ModelsListResult(result) => {
            remember_display_labels(
                &runtime,
                &label_user_id,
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
    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::ModelsListRequest(ModelsListRequest {
                harness_id: HarnessId(harness_id),
                op: "models.list".into(),
                thread_id: format!("repository:{repository_id}"),
                worktree_path: repository.path,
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
