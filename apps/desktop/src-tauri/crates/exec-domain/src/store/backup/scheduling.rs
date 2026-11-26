use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use tokio::sync::watch;

use super::super::Store;
use super::preferences::BackupPreferences;
use super::snapshot::{current_backup, sync_backup_directory, StagedBackup};

// A monotonic timer can lag wall time after sleep or a clock change. Recheck
// the checkpoint's wall-clock age before ever considering a write.
const MAX_SLEEP: Duration = Duration::from_secs(24 * 60 * 60);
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
    mut preferences: watch::Receiver<BackupPreferences>,
) {
    let staging_root = root.clone();
    if matches!(
        tokio::task::spawn_blocking(move || StagedBackup::discard_interrupted(&staging_root)).await,
        Ok(Err(_))
    ) {
        tracing::warn!(target: "backup", "could not remove an interrupted backup");
    }
    while let Ok(settings) = preferences
        .wait_for(|settings| settings.enabled)
        .await
        .map(|settings| *settings)
    {
        let delay = if activity.backup_is_safe() {
            let store = store.clone();
            let root = root.clone();
            let preferences = preferences.clone();
            match tokio::task::spawn_blocking(move || {
                refresh_checkpoint(&store, &root, settings, Some(&preferences))
            })
            .await
            {
                Ok(Ok(delay)) => delay,
                Ok(Err(_error)) => {
                    tracing::warn!(target: "backup", "scheduled backup skipped");
                    RETRY_INTERVAL
                }
                Err(_error) => {
                    tracing::warn!(target: "backup", "scheduled backup interrupted");
                    RETRY_INTERVAL
                }
            }
        } else {
            RETRY_INTERVAL
        };
        tokio::select! {
            _ = tokio::time::sleep(delay.min(MAX_SLEEP)) => {},
            changed = preferences.changed() => {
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
    settings: BackupPreferences,
    preferences: Option<&watch::Receiver<BackupPreferences>>,
) -> Result<Duration, String> {
    let interval = settings.interval_days.duration();
    if preferences.is_some_and(|current| !matches!(current.has_changed(), Ok(false))) {
        return Ok(interval);
    }
    let current = current_backup(root);
    if let Some(modified) = std::fs::symlink_metadata(&current)
        .ok()
        .filter(|metadata| metadata.is_file())
        .and_then(|metadata| metadata.modified().ok())
    {
        let age = SystemTime::now()
            .duration_since(modified)
            .unwrap_or_default();
        if age < interval {
            return Ok(interval - age);
        }
    }
    let staging = StagedBackup::new(root).map_err(|error| error.to_string())?;
    staging.write_and_validate(store)?;
    // The read guard serializes publication with changes, and the version
    // check also catches a change away from and back to the admitted value.
    let preference = preferences.map(watch::Receiver::borrow);
    if preferences.is_none_or(|current| matches!(current.has_changed(), Ok(false))) {
        staging
            .publish(&current)
            .map_err(|error| error.to_string())?;
        drop(preference);
        sync_backup_directory(root).map_err(|error| error.to_string())?;
    }
    Ok(interval)
}

#[cfg(test)]
pub fn create_scheduled_backup(store: &Store, root: &Path) -> Result<(), String> {
    let settings = BackupPreferences {
        enabled: true,
        ..BackupPreferences::default()
    };
    refresh_checkpoint(store, root, settings, None).map(|_| ())
}

#[cfg(test)]
mod lifecycle_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;

    #[test]
    fn default_interval_keeps_the_checkpoint_until_thirty_days() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("live.sqlite3")).unwrap();
        let root = dir.path().join("backups");
        create_scheduled_backup(&store, &root).unwrap();
        let current = current_backup(&root);
        let now = SystemTime::now();
        let day = Duration::from_secs(24 * 60 * 60);
        let just_under_thirty_days = now - day * 29;
        File::open(&current)
            .unwrap()
            .set_modified(just_under_thirty_days)
            .unwrap();

        create_scheduled_backup(&store, &root).unwrap();
        assert!(current.metadata().unwrap().modified().unwrap() < now - day * 28);

        File::open(&current)
            .unwrap()
            .set_modified(now - day * 30)
            .unwrap();
        create_scheduled_backup(&store, &root).unwrap();
        assert!(current.metadata().unwrap().modified().unwrap() >= now);
    }

    #[test]
    fn selected_interval_is_measured_from_the_existing_checkpoint() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("live.sqlite3")).unwrap();
        let root = dir.path().join("backups");
        let schedule = BackupPreferences {
            enabled: true,
            interval_days: 90.try_into().unwrap(),
        };
        refresh_checkpoint(&store, &root, schedule, None).unwrap();
        let current = current_backup(&root);
        let now = SystemTime::now();
        let day = Duration::from_secs(24 * 60 * 60);
        for modified in [now + day, now - day * 89] {
            File::open(&current)
                .unwrap()
                .set_modified(modified)
                .unwrap();
            let previous = current.metadata().unwrap().modified().unwrap();
            let remaining = refresh_checkpoint(&store, &root, schedule, None).unwrap();
            assert!(remaining > Duration::ZERO);
            assert_eq!(current.metadata().unwrap().modified().unwrap(), previous);
        }
        File::open(&current)
            .unwrap()
            .set_modified(now - day * 90)
            .unwrap();
        refresh_checkpoint(&store, &root, schedule, None).unwrap();
        assert!(current.metadata().unwrap().modified().unwrap() >= now);
    }
}
