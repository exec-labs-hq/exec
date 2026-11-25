use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use tokio::sync::watch;

use super::super::Store;
use super::snapshot::{current_backup, sync_backup_directory, StagedBackup};

const BACKUP_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
const RETRY_INTERVAL: Duration = Duration::from_secs(15 * 60);

/// Reports whether the execution host is idle enough to start a backup.
pub trait BackupActivityProbe: Send + Sync {
    fn backup_is_safe(&self) -> bool;
}

/// Sleep until enabled, then refresh the checkpoint on a bounded cadence.
pub async fn run_scheduled_backup(
    store: Arc<Store>,
    root: PathBuf,
    activity: Arc<dyn BackupActivityProbe>,
    mut enabled: watch::Receiver<bool>,
) {
    let staging_root = root.clone();
    if let Ok(Err(error)) =
        tokio::task::spawn_blocking(move || StagedBackup::discard_interrupted(&staging_root)).await
    {
        eprintln!("[backup] could not remove an interrupted backup: {error}");
    }
    while enabled.wait_for(|on| *on).await.is_ok() {
        let delay = if activity.backup_is_safe() {
            let store = store.clone();
            let root = root.clone();
            let preference = enabled.clone();
            match tokio::task::spawn_blocking(move || {
                refresh_checkpoint(&store, &root, Some(&preference))
            })
            .await
            {
                Ok(Ok(delay)) => delay,
                Ok(Err(error)) => {
                    eprintln!("[backup] scheduled backup skipped: {error}");
                    RETRY_INTERVAL
                }
                Err(error) => {
                    eprintln!("[backup] scheduled backup interrupted: {error}");
                    RETRY_INTERVAL
                }
            }
        } else {
            RETRY_INTERVAL
        };
        tokio::select! {
            _ = tokio::time::sleep(delay) => {},
            changed = enabled.changed() => {
                if changed.is_err() {
                    break;
                }
            }
        }
    }
}

fn refresh_checkpoint(
    store: &Store,
    root: &Path,
    enabled: Option<&watch::Receiver<bool>>,
) -> Result<Duration, String> {
    if enabled.is_some_and(|preference| preference.has_changed().is_err() || !*preference.borrow())
    {
        return Ok(BACKUP_INTERVAL);
    }
    let current = current_backup(root);
    if let Some(age) = std::fs::symlink_metadata(&current)
        .ok()
        .filter(|metadata| metadata.is_file())
        .and_then(|metadata| metadata.modified().ok())
        .and_then(|modified| SystemTime::now().duration_since(modified).ok())
    {
        if age < BACKUP_INTERVAL {
            return Ok(BACKUP_INTERVAL - age);
        }
    }
    let staging = StagedBackup::new(root).map_err(|error| error.to_string())?;
    staging.write_and_validate(store)?;
    // Serialize the final rename with a preference change. Validation and
    // syncing the candidate never make Settings wait for disk scans.
    let preference = enabled.map(watch::Receiver::borrow);
    if preference.as_deref().is_none_or(|on| *on) {
        staging
            .publish(&current)
            .map_err(|error| error.to_string())?;
        drop(preference);
        sync_backup_directory(root).map_err(|error| error.to_string())?;
    }
    Ok(BACKUP_INTERVAL)
}

#[cfg(test)]
pub fn create_scheduled_backup(store: &Store, root: &Path) -> Result<(), String> {
    refresh_checkpoint(store, root, None).map(|_| ())
}
