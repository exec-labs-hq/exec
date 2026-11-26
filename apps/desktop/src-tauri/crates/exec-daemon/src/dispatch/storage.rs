//! Private and visible storage maintenance owned by execd.

use exec_domain::reliability::ServiceError;
use exec_domain::storage::StorageUsage;
use exec_domain::store::backup::BackupInterval;
use serde::Deserialize;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;
use crate::worktree_cleanup::CleanupDays;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "storage_usage"
            | "storage_reclaim"
            | "storage_backup_preferences"
            | "storage_set_backup_preferences"
            | "storage_worktree_cleanup"
            | "storage_set_worktree_cleanup"
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct BackupPreferencesPatch {
    enabled: Option<bool>,
    interval_days: Option<BackupInterval>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct WorktreeCleanupUpdate {
    #[serde(deserialize_with = "serde::Deserialize::deserialize")]
    days: Option<CleanupDays>,
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let user = &context.principal.user_id;
    match name {
        "storage_worktree_cleanup" => to_json(&services.worktree_cleanup.get(user)?),
        "storage_set_worktree_cleanup" => {
            let WorktreeCleanupUpdate { days } = decode(payload)?;
            to_json(&services.worktree_cleanup.set(user, days)?)
        }
        "storage_backup_preferences" => to_json(&services.backup_settings.get()),
        "storage_set_backup_preferences" => {
            let BackupPreferencesPatch {
                enabled,
                interval_days,
            } = decode(payload)?;
            let preferences = services
                .backup_settings
                .update(enabled, interval_days)
                .map_err(|error| {
                    tracing::warn!(target: "backup", kind = ?error.kind(), "could not save preference");
                    ServiceError::new(
                        "backup_preference_unavailable",
                        "Exec could not save the backup preference. Try again.",
                        true,
                    )
                })?;
            to_json(&preferences)
        }
        "storage_usage" => usage(services).and_then(|usage| to_json(&usage)),
        "storage_reclaim" => {
            exec_domain::store::backup::retire_stale_backups(&services.private_roots.backups)
                .map_err(|_error| {
                    tracing::warn!(target: "backup", code = "storage_reclaim_failed", "could not remove dated backups");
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
