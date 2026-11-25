//! Private and visible storage maintenance owned by execd.

use exec_domain::reliability::ServiceError;
use exec_domain::storage::StorageUsage;
use serde::Deserialize;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "storage_usage"
            | "storage_reclaim"
            | "storage_backup_enabled"
            | "storage_set_backup_enabled"
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct BackupPreference {
    enabled: bool,
}

pub(super) fn dispatch(
    services: &Services,
    _context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "storage_backup_enabled" => to_json(&services.backup_settings.enabled()),
        "storage_set_backup_enabled" => {
            let BackupPreference { enabled } = decode(payload)?;
            services
                .backup_settings
                .set_enabled(enabled)
                .map_err(|error| {
                    eprintln!("[backup] could not save preference: {error}");
                    ServiceError::new(
                        "backup_preference_unavailable",
                        "Exec could not save the backup preference. Try again.",
                        true,
                    )
                })?;
            to_json(&enabled)
        }
        "storage_usage" => usage(services).and_then(|usage| to_json(&usage)),
        "storage_reclaim" => {
            exec_domain::store::backup::retire_stale_backups(&services.private_roots.backups)
                .map_err(|error| {
                    eprintln!("[backup] could not remove dated backups: {error}");
                    ServiceError::new(
                        "storage_reclaim_failed",
                        "Exec could not remove older automatic backups. Try again.",
                        true,
                    )
                })?;
            usage(services).and_then(|usage| to_json(&usage))
        }
        other => Err(unsupported(other)),
    }
}

fn usage(services: &Services) -> Result<StorageUsage, ServiceError> {
    exec_domain::storage::measured_storage_size(
        &services.private_roots.root,
        &services.visible_roots.worktrees,
        &services.visible_roots.drafts,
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
