//! Workspace store operations.
//!
//! These mirror `src/store.rs` in the desktop shell. `delete_repository` is not
//! served here: it first releases repository reviews through a desktop handle,
//! so it stays a shell concern until that release path is portable.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::{db_error, decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "load_workspace"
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
        "load_workspace" => {
            let workspace = services.store.load_workspace(user).map_err(db_error)?;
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
            let released =
                services
                    .runtime
                    .block_on(exec_domain::review::release_repository_reviews(
                        services.review.clone(),
                        user,
                        &args.repository_id,
                    ));
            if !released {
                return Err(ServiceError::new(
                    "repository_release_incomplete",
                    "This repository could not be removed. Try again.",
                    true,
                ));
            }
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
struct RepositoryArgs {
    repository_id: String,
}
