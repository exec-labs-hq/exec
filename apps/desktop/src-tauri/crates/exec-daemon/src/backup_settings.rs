use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tokio::sync::watch;

const ENABLED_FILE: &str = "automatic-backups-enabled";

/// Machine-local opt-in. It lives outside the database so restoring a backup
/// cannot turn automatic backups back on after the person disables them.
pub(crate) struct BackupSettings {
    root: PathBuf,
    enabled: watch::Sender<bool>,
    write_lock: Mutex<()>,
}

impl BackupSettings {
    pub(crate) fn open(root: &Path) -> Self {
        let enabled = match fs::symlink_metadata(root.join(ENABLED_FILE)) {
            Ok(metadata) => metadata.is_file(),
            Err(error) if error.kind() == ErrorKind::NotFound => false,
            Err(error) => {
                eprintln!("[backup] could not read preference: {error}");
                false
            }
        };
        Self {
            root: root.to_owned(),
            enabled: watch::channel(enabled).0,
            write_lock: Mutex::new(()),
        }
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<bool> {
        self.enabled.subscribe()
    }

    pub(crate) fn enabled(&self) -> bool {
        *self.enabled.borrow()
    }

    pub(crate) fn set_enabled(&self, enabled: bool) -> io::Result<()> {
        let _guard = self
            .write_lock
            .lock()
            .map_err(|_| io::Error::other("backup preference lock unavailable"))?;
        let changed = enabled != self.enabled();
        let path = self.root.join(ENABLED_FILE);
        #[cfg(unix)]
        let directory = fs::File::open(&self.root)?;
        if changed {
            if enabled {
                let mut options = fs::OpenOptions::new();
                options.create_new(true).write(true);
                #[cfg(unix)]
                std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
                options.open(&path)?;
            } else {
                match fs::remove_file(&path) {
                    Err(error) if error.kind() == ErrorKind::NotFound => {}
                    result => result?,
                }
                self.enabled.send_replace(false);
            }
        }
        #[cfg(unix)]
        if let Err(error) = directory.sync_all() {
            if changed && enabled {
                if let Err(rollback) = fs::remove_file(&path).and_then(|()| directory.sync_all()) {
                    eprintln!("[backup] could not roll back preference: {rollback}");
                }
            }
            return Err(error);
        }
        if changed && enabled {
            self.enabled.send_replace(true);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_settings_defaults_off_and_persists_both_changes() {
        let root = tempfile::tempdir().unwrap();
        let settings = BackupSettings::open(root.path());
        let mut receiver = settings.subscribe();
        assert!(!*receiver.borrow());

        settings.set_enabled(true).unwrap();
        assert!(receiver.has_changed().unwrap());
        assert!(*receiver.borrow_and_update());
        assert!(BackupSettings::open(root.path()).enabled());

        settings.set_enabled(true).unwrap();
        assert!(!receiver.has_changed().unwrap());
        settings.set_enabled(false).unwrap();
        assert!(receiver.has_changed().unwrap());
        assert!(!*receiver.borrow_and_update());
        assert!(!BackupSettings::open(root.path()).enabled());
    }

    #[test]
    fn backup_settings_failed_write_leaves_worker_disabled() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join(ENABLED_FILE)).unwrap();
        let settings = BackupSettings::open(root.path());
        let receiver = settings.subscribe();
        assert!(settings.set_enabled(true).is_err());
        assert!(!receiver.has_changed().unwrap());
        assert!(!settings.enabled());
    }
}
