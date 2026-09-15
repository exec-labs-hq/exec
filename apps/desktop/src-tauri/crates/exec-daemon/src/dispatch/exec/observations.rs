use std::io;
use std::path::{Path, PathBuf};

use exec_domain::exec::{
    confirmed_plan_path, digest_hex, disk_error, read_current, read_working_plan_bytes, valid_slug,
    PlanContentDriftResult, ScaffoldResult,
};
use exec_domain::git::observe_plan_git_propagation;
use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::super::support::to_json;
use super::common::{authorized_root, internal, invalid_request};
use crate::services::Services;

pub(super) fn content_drift(
    services: &Services,
    user_id: String,
    args: WorktreeArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_slug(&args.slug) {
        return Err(invalid_request());
    }
    let root = authorized_root(services, args.worktree_path, user_id)?;
    let Some(working) = read_working_plan_bytes(&root, &args.slug)? else {
        return to_json(&PlanContentDriftResult {
            confirmed: false,
            content_drift: false,
        });
    };
    let (manifest, bodies) = match read_current(&root, &args.slug) {
        Ok(value) => value,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return to_json(&PlanContentDriftResult {
                confirmed: false,
                content_drift: false,
            });
        }
        Err(_) => return Err(disk_error()),
    };
    let confirmed = manifest
        .members
        .iter()
        .zip(bodies)
        .find(|(member, _)| member.kind == "plan" && member.logical_path == "plan.md")
        .map(|(_, body)| body.into_bytes())
        .ok_or_else(disk_error)?;
    to_json(&PlanContentDriftResult {
        confirmed: true,
        content_drift: digest_hex(&working) != digest_hex(&confirmed),
    })
}

pub(super) fn git_propagation(
    services: &Services,
    user_id: String,
    args: WorktreeArgs,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_slug(&args.slug) {
        return Err(invalid_request());
    }
    let root = authorized_root(services, args.worktree_path.clone(), user_id.clone())?;
    let default_branch = services
        .store
        .repository_base_branch_for_worktree(&user_id, &args.worktree_path)
        .map_err(internal)?
        .filter(|branch| !branch.is_empty())
        .ok_or_else(|| {
            ServiceError::new(
                "repository_unavailable",
                "Exec couldn't determine this repository's default branch.",
                true,
            )
        })?;
    let confirmed_plan = confirmed_plan_path(&root, &args.slug).map_err(|_| disk_error())?;
    let relative = PathBuf::from(".exec")
        .join("plans")
        .join(args.slug)
        .join("plan.md");
    to_json(&services.runtime.block_on(observe_plan_git_propagation(
        &root,
        &confirmed_plan,
        &relative,
        &default_branch,
    ))?)
}

pub(super) fn scaffold(
    services: &Services,
    user_id: String,
    args: WorktreePathArgs,
) -> Result<serde_json::Value, ServiceError> {
    let changed = exec_domain::exec::scaffold_repository(&authorized_root(
        services,
        args.worktree_path,
        user_id,
    )?)?;
    to_json(&ScaffoldResult { changed })
}

pub(super) fn base_drift(
    services: &Services,
    user_id: String,
    args: PlanArgs,
) -> Result<serde_json::Value, ServiceError> {
    let binding = services
        .store
        .plan_implementation_worktree(&user_id, &args.plan_id)
        .map_err(internal)?;
    let revision = services
        .store
        .latest_local_plan_revision(&user_id, &args.plan_id)
        .map_err(internal)?;
    let (Some(binding), Some(revision)) = (binding, revision) else {
        return to_json(&Option::<PlanBaseDrift>::None);
    };
    let Some(planned_commit) = revision.planned_against_commit else {
        return to_json(&Option::<PlanBaseDrift>::None);
    };
    let current_commit = services
        .runtime
        .block_on(exec_domain::git::current_head(Path::new(
            &binding.worktree_path,
        )))?;
    if current_commit == planned_commit {
        return to_json(&Option::<PlanBaseDrift>::None);
    }
    to_json(&Some(PlanBaseDrift {
        planned_commit,
        current_commit,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct WorktreeArgs {
    pub(super) slug: String,
    pub(super) worktree_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct WorktreePathArgs {
    pub(super) worktree_path: String,
}

#[derive(Deserialize)]
pub(super) struct PlanArgs {
    pub(super) plan_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlanBaseDrift {
    planned_commit: String,
    current_commit: String,
}
