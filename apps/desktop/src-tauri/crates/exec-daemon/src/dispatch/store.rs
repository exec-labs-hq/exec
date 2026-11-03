//! Workspace store operations.
//!
//! These mirror `src/store.rs` in the desktop shell.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::{db_error, decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "load_workspace"
            | "repository_resolve_user_navigation"
            | "repository_record_user_navigation"
            | "collection_repository_sharing_statuses"
            | "collection_enable_repository_sharing"
            | "collection_disable_repository_sharing"
            | "delete_repository"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let principal = &context.principal;
    let user = &principal.user_id;
    match name {
        "repository_resolve_user_navigation" | "repository_record_user_navigation" => {
            super::repository_navigation::dispatch(services, context, name, payload)
        }
        "load_workspace" => {
            let args: WorkspaceArgs = decode(payload)?;
            let workspace = services
                .store
                .load_workspace_with_archives(user, args.include_archived)
                .map_err(db_error)?;
            to_json(&workspace)
        }
        "collection_repository_sharing_statuses" => {
            let rows = services
                .store
                .repository_sharing_statuses(user)
                .map_err(db_error)?;
            to_json(&rows)
        }
        "collection_enable_repository_sharing" => {
            let args: RepositoryArgs = decode(payload)?;
            let status = services
                .store
                .enable_repository_sharing(user, &args.repository_id, now_secs(services))
                .map_err(db_error)?;
            to_json(&status)
        }
        "collection_disable_repository_sharing" => {
            let args: RepositoryArgs = decode(payload)?;
            let disabled = services
                .store
                .disable_repository_sharing(user, &args.repository_id, now_secs(services))
                .map_err(db_error)?;
            to_json(&disabled)
        }
        "delete_repository" => {
            let args: RepositoryArgs = decode(payload)?;
            services
                .store
                .soft_delete_repository(user, &args.repository_id)
                .map_err(db_error)?;
            to_json(&())
        }
        other => Err(unsupported(other)),
    }
}

fn now_secs(services: &Services) -> i64 {
    services.now_ms() / 1000
}

#[derive(Deserialize)]
struct WorkspaceArgs {
    #[serde(default)]
    include_archived: bool,
}

#[derive(Deserialize)]
struct RepositoryArgs {
    repository_id: String,
}

#[cfg(test)]
mod tests {
    #[test]
    fn repository_user_navigation_is_available_through_native_dispatch() {
        assert!(super::supports("repository_resolve_user_navigation"));
        assert!(super::supports("repository_record_user_navigation"));
    }
}
