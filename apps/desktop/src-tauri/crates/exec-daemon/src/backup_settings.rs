use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use exec_domain::exec::read_bounded;
use exec_domain::store::backup::{BackupInterval, BackupPreferences};
use tokio::sync::watch;

const PREFERENCES_FILE: &str = "automatic-backup-preferences.json";
const LEGACY_OPT_IN: &str = "automatic-backups-enabled";
const PREFERENCES_MAX_BYTES: u64 = 256;

/// Machine-local preferences that are independent of the database being backed up.
pub(crate) struct BackupSettings {
    root: PathBuf,
    preferences: watch::Sender<BackupPreferences>,
    write_lock: Mutex<()>,
}

impl BackupSettings {
    pub(crate) fn open(root: &Path) -> Self {
        let preferences = read_preferences(root).unwrap_or_else(|error| {
            tracing::warn!(target: "backup", kind = ?error.kind(), "could not read preferences");
            BackupPreferences::default()
        });
        Self {
            root: root.to_owned(),
            preferences: watch::channel(preferences).0,
            write_lock: Mutex::new(()),
        }
    }

    #[allow(dead_code)]
    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<BackupPreferences> {
        self.preferences.subscribe()
    }

    pub(crate) fn get(&self) -> BackupPreferences {
        *self.preferences.borrow()
    }

    pub(crate) fn update(
        &self,
        enabled: Option<bool>,
        interval_days: Option<BackupInterval>,
    ) -> io::Result<BackupPreferences> {
        let _guard = self
            .write_lock
            .lock()
            .map_err(|_| io::Error::other("backup preference lock unavailable"))?;
        let current = self.get();
        let next = BackupPreferences {
            enabled: enabled.unwrap_or(current.enabled),
            interval_days: interval_days.unwrap_or(current.interval_days),
        };
        #[cfg(unix)]
        let directory = fs::File::open(&self.root)?;
        if next == current {
            #[cfg(unix)]
            directory.sync_all()?;
            return Ok(current);
        }
        persist_preferences(&self.root, next)?;
        #[cfg(unix)]
        if let Err(error) = directory.sync_all() {
            if !current.enabled && next.enabled {
                // Only start automatic backups after making the opt-in durable.
                if let Err(rollback) =
                    persist_preferences(&self.root, current).and_then(|()| directory.sync_all())
                {
                    tracing::warn!(target: "backup", kind = ?rollback.kind(), "could not roll back preferences");
                }
            } else {
                // A visible pause should also stop the running scheduler.
                self.preferences.send_replace(next);
            }
            return Err(error);
        }
        self.preferences.send_replace(next);
        Ok(next)
    }
}

fn persist_preferences(root: &Path, preferences: BackupPreferences) -> io::Result<()> {
    let mut staged = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(staged.as_file_mut(), &preferences)?;
    staged.as_file().sync_all()?;
    staged
        .persist(root.join(PREFERENCES_FILE))
        .map_err(|error| error.error)?;
    Ok(())
}

fn read_preferences(root: &Path) -> io::Result<BackupPreferences> {
    let path = root.join(PREFERENCES_FILE);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() => {
            let bytes = read_bounded(&path, PREFERENCES_MAX_BYTES)?;
            serde_json::from_slice(&bytes).map_err(Into::into)
        }
        Ok(_) => Err(io::Error::new(
            ErrorKind::InvalidData,
            "invalid backup preferences file",
        )),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(BackupPreferences {
            enabled: fs::symlink_metadata(root.join(LEGACY_OPT_IN))
                .is_ok_and(|metadata| metadata.is_file()),
            ..BackupPreferences::default()
        }),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_settings_default_off_and_persist_interval_across_disable() {
        let root = tempfile::tempdir().unwrap();
        let settings = BackupSettings::open(root.path());
        let mut receiver = settings.subscribe();
        assert_eq!(*receiver.borrow(), BackupPreferences::default());
        assert_eq!(u16::from(receiver.borrow().interval_days), 30);

        settings.update(Some(true), None).unwrap();
        assert!(receiver.has_changed().unwrap());
        assert!(receiver.borrow_and_update().enabled);
        assert!(BackupSettings::open(root.path()).get().enabled);

        let interval = BackupInterval::try_from(90).unwrap();
        settings.update(None, Some(interval)).unwrap();
        settings.update(Some(false), None).unwrap();
        let paused = *receiver.borrow_and_update();
        assert!(!paused.enabled);
        assert_eq!(paused.interval_days, interval);
        assert_eq!(BackupSettings::open(root.path()).get(), paused);
        settings.update(Some(false), None).unwrap();
        assert!(!receiver.has_changed().unwrap());
    }

    #[test]
    fn backup_settings_failed_write_leaves_worker_disabled() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join(PREFERENCES_FILE)).unwrap();
        let settings = BackupSettings::open(root.path());
        let receiver = settings.subscribe();
        assert!(settings.update(Some(true), None).is_err());
        assert!(!receiver.has_changed().unwrap());
        assert_eq!(settings.get(), BackupPreferences::default());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn invalid_preferences_fail_closed_even_if_a_legacy_opt_in_exists() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join(LEGACY_OPT_IN), []).unwrap();
        assert!(BackupSettings::open(root.path()).get().enabled);
        fs::write(
            root.path().join(PREFERENCES_FILE),
            br#"{"enabled":true,"interval_days":1}"#,
        )
        .unwrap();
        assert_eq!(
            BackupSettings::open(root.path()).get(),
            BackupPreferences::default()
        );
    }
}
