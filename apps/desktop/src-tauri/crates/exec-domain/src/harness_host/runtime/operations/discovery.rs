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
                plan_policy: None,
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

pub async fn plan_harness_models(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    plan_id: String,
    repository_id: String,
    harness_id: String,
) -> Result<ModelsListResult, ServiceError> {
    validate_harness_selection(&harness_id, None)?;
    let runtime = runtime.clone();
    let scope = owned_plan_repository(
        runtime.store.clone(),
        user_id.clone(),
        plan_id,
        repository_id,
    )
    .await?;
    let response = runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::ModelsListRequest(ModelsListRequest {
                harness_id: HarnessId(harness_id),
                op: "models.list".into(),
                plan_policy: Some(plan_tool_policy()),
                thread_id: scope.scope_id,
                worktree_path: scope.working_directory,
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
        _ => Err(unexpected_response()),
    }
}
