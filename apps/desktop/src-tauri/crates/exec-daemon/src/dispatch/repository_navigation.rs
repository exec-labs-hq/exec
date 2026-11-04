use std::path::Path;

use exec_domain::{
    git::git,
    reliability::ServiceError,
    store::{Store, Thread},
};
use serde::Deserialize;

use super::{
    support::{db_error, decode, to_json},
    RequestContext,
};
use crate::services::Services;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ResolveArgs {
    repository_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RecordArgs {
    repository_id: String,
    thread_id: String,
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let user = &context.principal.user_id;
    if name == "repository_resolve_user_navigation" {
        let args: ResolveArgs = decode(payload)?;
        let thread = services
            .store
            .resolve_repository_user_navigation(user, &args.repository_id)
            .map_err(db_error)?;
        let valid = match thread {
            Some(thread)
                if services.runtime.block_on(checkout_matches(
                    &services.store,
                    user,
                    &thread,
                ))? =>
            {
                Some(thread)
            }
            _ => None,
        };
        return to_json(&valid);
    }
    let args: RecordArgs = decode(payload)?;
    let thread = services
        .store
        .active_repository_thread(user, &args.thread_id)
        .map_err(db_error)?;
    let Some(thread) =
        thread.filter(|thread| thread.repository_id.as_deref() == Some(&args.repository_id))
    else {
        return Err(unavailable());
    };
    if !services
        .runtime
        .block_on(checkout_matches(&services.store, user, &thread))?
    {
        return Err(unavailable());
    }
    to_json(
        &services
            .store
            .record_repository_user_navigation(
                user,
                &args.repository_id,
                &args.thread_id,
                services.now_ms(),
            )
            .map_err(db_error)?,
    )
}

fn unavailable() -> ServiceError {
    ServiceError::new(
        "workspace_unavailable",
        "Choose an available project workspace.",
        true,
    )
}

async fn checkout_matches(
    store: &Store,
    user: &str,
    thread: &Thread,
) -> Result<bool, ServiceError> {
    let Some(repository_id) = thread.repository_id.as_deref() else {
        return Ok(false);
    };
    let Some(repository) = store.repository(user, repository_id).map_err(db_error)? else {
        return Ok(false);
    };
    let path = Path::new(&thread.worktree_path);
    if !std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir()) {
        return Ok(false);
    }
    let (project, checkout) = tokio::join!(
        git(
            Path::new(&repository.path),
            &[
                "--no-optional-locks",
                "rev-parse",
                "--path-format=absolute",
                "--git-common-dir"
            ]
        ),
        git(
            path,
            &[
                "--no-optional-locks",
                "rev-parse",
                "--path-format=absolute",
                "--show-toplevel",
                "--git-common-dir",
                "--symbolic-full-name",
                "HEAD"
            ]
        ),
    );
    let (Ok(project), Ok(checkout)) = (project, checkout) else {
        return Ok(false);
    };
    let mut lines = checkout.lines();
    let (Some(root), Some(common), Some(branch)) = (lines.next(), lines.next(), lines.next())
    else {
        return Ok(false);
    };
    Ok(same_existing_path(path, root)
        && same_existing_path(&project, common)
        && branch == format!("refs/heads/{}", thread.branch))
}

fn same_existing_path(left: impl AsRef<Path>, right: impl AsRef<Path>) -> bool {
    std::fs::canonicalize(left)
        .ok()
        .zip(std::fs::canonicalize(right).ok())
        .is_some_and(|(left, right)| left == right)
}

#[cfg(test)]
#[path = "repository_navigation_tests.rs"]
mod tests;
