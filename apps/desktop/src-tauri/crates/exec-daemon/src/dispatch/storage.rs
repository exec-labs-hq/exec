//! Private and visible storage maintenance owned by execd.

use exec_domain::reliability::ServiceError;
use exec_domain::storage::StorageUsage;

use super::support::{to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(name, "storage_usage" | "storage_reclaim")
}

pub(super) fn dispatch(
    services: &Services,
    _context: &RequestContext,
    name: &str,
    _payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "storage_usage" => usage(services).and_then(|usage| to_json(&usage)),
        "storage_reclaim" => {
            exec_domain::storage::remove_directory_contents(&services.private_roots.review_cache)
                .map_err(|_| unavailable())?;
            exec_domain::store::backup::retire_stale_backups(&services.private_roots.backups)
                .map_err(|_| unavailable())?;
            usage(services).and_then(|usage| to_json(&usage))
        }
        other => Err(unsupported(other)),
    }
}

fn usage(services: &Services) -> Result<StorageUsage, ServiceError> {
    exec_domain::storage::measured_storage_size(
        &services.private_roots.root,
        &services.visible_roots.worktrees,
    )
    .map(StorageUsage::new)
    .map_err(|_| unavailable())
}

fn unavailable() -> ServiceError {
    ServiceError::new(
        "storage_unavailable",
        "Exec could not inspect local storage. Try again.",
        true,
    )
}
