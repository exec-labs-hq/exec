use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::super::Store;
use super::validation::validate_backup;

const CURRENT_BACKUP: &str = "exec-current.db";
const STAGING_DIRECTORY: &str = ".exec-current-staging";
const STAGING_DATABASE: &str = "checkpoint.db";
const STAGING_FILES: &[&str] = &[
    STAGING_DATABASE,
    "checkpoint.db-journal",
    "checkpoint.db-wal",
    "checkpoint.db-shm",
];

pub(super) fn current_backup(root: &Path) -> PathBuf {
    root.join(CURRENT_BACKUP)
}

pub(super) fn sync_backup_directory(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    return File::open(path)?.sync_all();
    #[cfg(not(unix))]
    {
        let _ = path;
        Ok(())
    }
}

/// Only the one daemon that owns this data root creates scheduled checkpoints.
/// A fixed private staging location lets the next run reclaim an interrupted
/// candidate without scanning unrelated files or accumulating partial copies.
pub(super) struct StagedBackup(PathBuf);

impl StagedBackup {
    pub(super) fn new(root: &Path) -> io::Result<Self> {
        fs::create_dir_all(root)?;
        if let Some(parent) = root.parent().filter(|path| !path.as_os_str().is_empty()) {
            sync_backup_directory(parent)?;
        }
        let directory = root.join(STAGING_DIRECTORY);
        Self::discard_interrupted(root)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new().mode(0o700).create(&directory)?;
        }
        #[cfg(not(unix))]
        fs::create_dir(&directory)?;
        Ok(Self(directory))
    }

    pub(super) fn discard_interrupted(root: &Path) -> io::Result<()> {
        let directory = root.join(STAGING_DIRECTORY);
        match fs::symlink_metadata(&directory) {
            Ok(metadata) if metadata.is_dir() => {
                remove_staging_files(&directory)?;
                fs::remove_dir(directory)
            }
            Ok(_) => Err(io::Error::other("backup staging path is not a directory")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub(super) fn write_and_validate(&self, store: &Store) -> Result<(), String> {
        self.write_and_validate_with(store, |path| store.clone_backup_candidate(path))
    }

    pub(super) fn write_and_validate_with(
        &self,
        store: &Store,
        clone: impl FnOnce(&Path) -> Result<bool, String>,
    ) -> Result<(), String> {
        let database = self.0.join(STAGING_DATABASE);
        if !clone(&database)? {
            remove_staging_files(&self.0).map_err(|error| error.to_string())?;
            store.write_compact_backup_candidate(&database)?;
        }
        validate_backup(&database)?;
        let file = File::options()
            .write(true)
            .open(database)
            .map_err(|error| error.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(|error| error.to_string())?;
        }
        file.set_modified(SystemTime::now())
            .map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())
    }

    pub(super) fn publish(&self, destination: &Path) -> io::Result<()> {
        fs::rename(self.0.join(STAGING_DATABASE), destination)
    }
}

impl Drop for StagedBackup {
    fn drop(&mut self) {
        let _ = remove_staging_files(&self.0);
        let _ = fs::remove_dir(&self.0);
    }
}

fn remove_staging_files(directory: &Path) -> io::Result<()> {
    for name in STAGING_FILES {
        if let Err(error) = fs::remove_file(directory.join(name)) {
            if error.kind() != io::ErrorKind::NotFound {
                return Err(error);
            }
        }
    }
    Ok(())
}
