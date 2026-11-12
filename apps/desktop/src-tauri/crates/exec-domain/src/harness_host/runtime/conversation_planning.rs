//! Durable Plan-mode folders used by create and resume.

use super::*;
use crate::harness_host::protocol::PlanningEnvironment;
use crate::orchestration::skills::publish_planner_guide;

/// Reserve and provision the plan folder of a Plan-mode chat, and publish the
/// planner guide beside it. The chat needs no delegation or control Run.
pub(super) async fn provision_planning_environment(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    thread_id: &str,
    conversation_id: &str,
    request: &str,
) -> Result<PlanningEnvironment, ServiceError> {
    let unavailable = || {
        ServiceError::new(
            "planning_unavailable",
            "This plan could not be prepared. Please try again.",
            true,
        )
    };
    let store = runtime.store.clone();
    let (user_id, thread_id) = (user_id.to_string(), thread_id.to_string());
    let (conversation_id, request) = (conversation_id.to_string(), request.to_string());
    let artifacts = run_ledger(move || {
        store
            .provision_plan_for_chat(&user_id, &thread_id, &conversation_id, &request)
            .map_err(LedgerError::Database)
    })
    .await
    .map_err(|_| unavailable())?;
    publish_planner_guide(std::path::Path::new(&artifacts.worktree_path))
        .map_err(|_| unavailable())?;
    Ok(PlanningEnvironment {
        directory: artifacts.directory,
    })
}

/// The plan folder a resumed Plan-mode chat keeps writing to. A chat with no
/// recorded session is an ordinary chat and gets none.
pub(super) async fn recover_planning_environment(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    conversation_id: &str,
) -> Result<Option<PlanningEnvironment>, ServiceError> {
    let store = runtime.store.clone();
    let (user_id, conversation_id) = (user_id.to_string(), conversation_id.to_string());
    let artifacts = run_ledger(move || {
        store
            .plan_session_artifacts(&user_id, &conversation_id)
            .map_err(LedgerError::Database)
    })
    .await
    .map_err(|_| {
        ServiceError::new(
            "planning_unavailable",
            "This plan could not be prepared. Please try again.",
            true,
        )
    })?;
    artifacts
        .map(|artifacts| {
            publish_planner_guide(std::path::Path::new(&artifacts.worktree_path)).map_err(
                |_| {
                    ServiceError::new(
                        "planning_unavailable",
                        "This plan could not be prepared. Please try again.",
                        true,
                    )
                },
            )?;
            Ok(PlanningEnvironment {
                directory: artifacts.directory,
            })
        })
        .transpose()
}

/// Bind `EXEC_PLANNING_DIR` on Run 2+ and resumed Loop pursuits that reuse an existing plan folder.
pub(super) async fn recover_loop_planning_environment(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    thread_id: &str,
    run_id: &str,
) -> Result<Option<PlanningEnvironment>, ServiceError> {
    let store = runtime.store.clone();
    let (user_id, thread_id, run_id) = (
        user_id.to_string(),
        thread_id.to_string(),
        run_id.to_string(),
    );
    let artifacts = run_ledger(move || {
        store
            .loop_run_plan_artifacts(&user_id, &thread_id, &run_id)
            .map_err(LedgerError::Database)
    })
    .await?;
    artifacts
        .map(|artifacts| {
            publish_planner_guide(std::path::Path::new(&artifacts.worktree_path)).map_err(
                |_| {
                    ServiceError::new(
                        "planning_unavailable",
                        "This plan could not be prepared. Please try again.",
                        true,
                    )
                },
            )?;
            Ok(PlanningEnvironment {
                directory: artifacts.directory,
            })
        })
        .transpose()
}
