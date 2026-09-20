//! Authorization and error mapping for Goal and Run commands.

use std::path::PathBuf;

use exec_domain::exec::goal::artifacts::RunArtifactRef;
use exec_domain::reliability::ServiceError;

use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) struct OwnedRunArtifacts {
    pub(super) worktree: PathBuf,
    pub(super) run: RunArtifactRef,
}

pub(super) fn goal_unavailable() -> ServiceError {
    ServiceError::new("goal_unavailable", "That Goal is unavailable.", false)
}

pub(super) fn run_unavailable() -> ServiceError {
    ServiceError::new("run_unavailable", "That Run is unavailable.", false)
}

pub(super) fn repository_unavailable() -> ServiceError {
    ServiceError::new(
        "repository_unavailable",
        "That repository is unavailable.",
        false,
    )
}

pub(super) fn invalid_request(message: &str) -> ServiceError {
    ServiceError::new("invalid_request", message, false)
}

pub(super) fn storage_error(_error: String) -> ServiceError {
    ServiceError::new(
        "goals_unavailable",
        "Goal data is unavailable right now. Try again.",
        true,
    )
}

pub(super) fn mutation_error(error: String) -> ServiceError {
    match error.as_str() {
        "Goal is unavailable." | "Repository is unavailable." => goal_unavailable(),
        "This Goal changed since you loaded it. Reload and try again." => ServiceError::new(
            "goal_version_conflict",
            "This Goal changed since you loaded it. Reload and try again.",
            true,
        ),
        "Goal identity is not valid."
        | "Goal title is not valid."
        | "Goal objective is not valid."
        | "Goal update has no changes."
        | "Plan identity is not valid." => invalid_request(&error),
        _ => storage_error(error),
    }
}

pub(super) fn owned_run_artifacts(
    services: &Services,
    context: &RequestContext,
    run_id: &str,
) -> Result<OwnedRunArtifacts, ServiceError> {
    let user_id = &context.principal.user_id;
    let run = services
        .store
        .run(user_id, run_id)
        .map_err(storage_error)?
        .ok_or_else(run_unavailable)?;
    let goal = services
        .store
        .goal(user_id, &run.goal_id)
        .map_err(storage_error)?
        .ok_or_else(run_unavailable)?;
    if goal.repository_id != run.repository_id {
        return Err(run_unavailable());
    }
    let thread = services
        .store
        .active_repository_thread(user_id, &run.thread_id)
        .map_err(storage_error)?
        .ok_or_else(run_unavailable)?;
    if thread.repository_id.as_deref() != Some(run.repository_id.as_str())
        || thread.worktree_path.is_empty()
    {
        return Err(run_unavailable());
    }
    let run = RunArtifactRef::new(goal.slug, run.id).map_err(|_| run_unavailable())?;
    Ok(OwnedRunArtifacts {
        worktree: PathBuf::from(thread.worktree_path),
        run,
    })
}
