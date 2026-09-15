use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use super::super::Store;
use super::retention::retire_stale_backups;
use super::{restore_backup_to, validate_backup};

const BACKUP_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

/// Reports whether a backup can safely start without racing live work.
///
/// The execution host owns that knowledge. The Store deliberately knows only
/// the small question it needs answered, not a host runtime implementation.
pub trait BackupActivityProbe: Send + Sync {
    fn backup_is_safe(&self) -> bool;
}

/// Run the periodic backup worker until its host shuts down.
///
/// The host selects the executor and cancellation policy. This loop owns only
/// the domain work and its bounded cadence.
pub async fn run_scheduled_backup(
    store: Arc<Store>,
    root: PathBuf,
    activity: Arc<dyn BackupActivityProbe>,
) {
    loop {
        if activity.backup_is_safe() {
            let store = store.clone();
            let root = root.clone();
            let result =
                tokio::task::spawn_blocking(move || create_scheduled_backup(&store, &root)).await;
            if let Ok(Err(error)) = result {
                eprintln!("[backup] scheduled backup skipped: {error}");
            }
        }
        tokio::time::sleep(BACKUP_INTERVAL).await;
    }
}

pub fn create_scheduled_backup(store: &Store, root: &Path) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|error| error.to_string())?;
    let mut backups = std::fs::read_dir(root)
        .map_err(|error| error.to_string())?
        .flatten()
        .filter(|entry| {
            entry
                .path()
                .extension()
                .is_some_and(|extension| extension == "db")
        })
        .collect::<Vec<_>>();
    backups.sort_by_key(|entry| {
        entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
    });
    if backups
        .last()
        .and_then(|entry| entry.metadata().ok())
        .and_then(|metadata| metadata.modified().ok())
        .and_then(|modified| SystemTime::now().duration_since(modified).ok())
        .is_some_and(|age| age < BACKUP_INTERVAL)
    {
        return Ok(());
    }
    let name = chrono::Utc::now()
        .format("exec-%Y-%m-%d-%H%M%S.db")
        .to_string();
    let backup = root.join(name);
    store.backup_to(&backup)?;
    let drill = root.join(format!(
        ".restore-drill-{}.db",
        uuid::Uuid::new_v4().simple()
    ));
    let validation = validate_backup(&backup)
        .and_then(|()| restore_backup_to(&backup, &drill))
        .and_then(|()| validate_backup(&drill));
    let _ = std::fs::remove_file(&drill);
    if let Err(error) = validation {
        let _ = std::fs::remove_file(&backup);
        return Err(error);
    }
    retire_stale_backups(root)
}
