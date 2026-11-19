//! Registered-worktree Git inspection.

mod source_control;

use std::path::{Path, PathBuf};

use exec_domain::fs::ensure_registered_path;
use exec_domain::git::{
    file_at_spec, git, git_review_at, git_status_at, safe_git_ref, safe_relative_path,
};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    source_control::supports(name)
        || matches!(
            name,
            "git_status" | "git_review_status" | "git_file_head" | "git_file_base"
        )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    if source_control::supports(name) {
        return source_control::dispatch(services, context, name, payload);
    }
    let principal = &context.principal;
    match name {
        "git_status" => {
            let args: WorktreeArgs = decode(payload)?;
            let root = registered_root(services, &principal.user_id, &args.worktree_path)?;
            to_json(&services.runtime.block_on(git_status_at(&root))?)
        }
        "git_review_status" => {
            let args: ReviewArgs = decode(payload)?;
            let root = registered_root(services, &principal.user_id, &args.worktree_path)?;
            let base = safe_git_ref(&args.base_branch)?.to_owned();
            to_json(&services.runtime.block_on(git_review_at(&root, &base))?)
        }
        "git_file_head" => {
            let args: FileArgs = decode(payload)?;
            let root = registered_root(services, &principal.user_id, &args.worktree_path)?;
            let relative = safe_relative_path(&args.rel_path)?;
            to_json(&services.runtime.block_on(file_at_spec(
                &root,
                format!("HEAD:{}", relative.to_string_lossy()),
            ))?)
        }
        "git_file_base" => {
            let args: FileBaseArgs = decode(payload)?;
            let root = registered_root(services, &principal.user_id, &args.worktree_path)?;
            let relative = safe_relative_path(&args.rel_path)?.to_owned();
            let base = safe_git_ref(&args.base_branch)?.to_owned();
            let merge_base = services
                .runtime
                .block_on(git(&root, &["merge-base", "HEAD", &base]))?;
            to_json(&services.runtime.block_on(file_at_spec(
                &root,
                format!("{merge_base}:{}", relative.to_string_lossy()),
            ))?)
        }
        other => Err(unsupported(other)),
    }
}

fn registered_root(services: &Services, user_id: &str, raw: &str) -> Result<PathBuf, ServiceError> {
    let roots = services
        .store
        .registered_roots(user_id)
        .map_err(|_| database_unavailable())?;
    ensure_registered_path(Path::new(raw), &roots).map_err(|_| path_denied())
}

fn database_unavailable() -> ServiceError {
    ServiceError::new(
        "unavailable",
        "The local repository database is unavailable.",
        true,
    )
}

fn path_denied() -> ServiceError {
    ServiceError::new(
        "permission_denied",
        "The requested path is outside the registered repository.",
        false,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct WorktreeArgs {
    worktree_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ReviewArgs {
    worktree_path: String,
    base_branch: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct FileArgs {
    worktree_path: String,
    rel_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct FileBaseArgs {
    worktree_path: String,
    base_branch: String,
    rel_path: String,
}
