//! Lifetime-held writer ownership for both runtime and shared personal notes.
use crate::notes::dir::{component, Dir};
use exec_memory_protocol::MemoryProtocolError;
use std::{
    fs::File,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::MetadataExt,
    },
    path::Path,
};

pub struct MemoryOwnership {
    locks: Vec<File>,
    directories: Vec<Dir>,
}

impl Drop for MemoryOwnership {
    fn drop(&mut self) {
        for lock in &self.locks {
            let _ = unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_UN) };
        }
    }
}

impl MemoryOwnership {
    pub fn acquire(data_dir: &Path, notes_root: &Path) -> Result<Self, MemoryProtocolError> {
        let mut dirs = vec![
            Dir::open(data_dir, true, true).map_err(error)?,
            Dir::open(notes_root, true, true).map_err(error)?,
        ];
        dirs.sort_by(|a, b| a.path.cmp(&b.path));
        dirs.dedup_by(|a, b| a.path == b.path);
        let mut locks = Vec::with_capacity(dirs.len());
        for dir in &dirs {
            dir.revalidate().map_err(error)?;
            let name = component(".owner.lock").map_err(error)?;
            let fd = unsafe {
                libc::openat(
                    dir.file.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDWR
                        | libc::O_CREAT
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC
                        | libc::O_NONBLOCK,
                    0o600,
                )
            };
            if fd < 0 {
                return Err(error(std::io::Error::last_os_error()));
            }
            let file = unsafe { File::from_raw_fd(fd) };
            let meta = file.metadata().map_err(error)?;
            if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } || meta.nlink() != 1 {
                return Err(MemoryProtocolError::Unauthorized(
                    "Unsafe memory ownership file".into(),
                ));
            }
            if unsafe { libc::fchmod(fd, 0o600) } != 0 {
                return Err(error(std::io::Error::last_os_error()));
            }
            if unsafe { libc::flock(fd, libc::LOCK_EX | libc::LOCK_NB) } != 0 {
                return Err(MemoryProtocolError::ServiceUnavailable(
                    "Memory already has an active writer".into(),
                ));
            }
            locks.push(file);
        }
        Ok(Self {
            locks,
            directories: dirs,
        })
    }
    pub fn revalidate(&self) -> Result<(), MemoryProtocolError> {
        for dir in &self.directories {
            dir.revalidate().map_err(error)?;
        }
        Ok(())
    }
}

fn error(value: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(format!("Memory ownership failed: {}", value.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ownership_covers_shared_notes_and_releases_on_drop() {
        let temp = tempfile::tempdir().unwrap();
        let notes = temp.path().join("notes");
        let one = temp.path().join("one");
        let two = temp.path().join("two");
        let owner = MemoryOwnership::acquire(&one, &notes).unwrap();
        assert!(MemoryOwnership::acquire(&one, &notes).is_err());
        assert!(MemoryOwnership::acquire(&two, &notes).is_err());
        drop(owner);
        assert!(MemoryOwnership::acquire(&two, &notes).is_ok());
        assert_eq!(
            std::fs::metadata(notes.join(".owner.lock")).unwrap().mode() & 0o777,
            0o600
        );
    }
    #[test]
    fn ownership_never_follows_lock_symlinks() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().join("data");
        std::fs::create_dir(&data).unwrap();
        let target = temp.path().join("untouched");
        std::fs::write(&target, b"original").unwrap();
        std::os::unix::fs::symlink(&target, data.join(".owner.lock")).unwrap();
        assert!(MemoryOwnership::acquire(&data, &temp.path().join("notes")).is_err());
        assert_eq!(std::fs::read(target).unwrap(), b"original");
    }

    #[tokio::test]
    async fn replacing_an_owned_directory_refuses_subsequent_database_work() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("memory");
        let notes = root.path().join("notes");
        let owner = std::sync::Arc::new(MemoryOwnership::acquire(&data, &notes).unwrap());
        let db = crate::db::DbHandle::open(root.path().join("exec.db"))
            .unwrap()
            .with_ownership(owner);
        std::fs::rename(&data, root.path().join("old-memory")).unwrap();
        std::fs::create_dir(&data).unwrap();
        assert!(db.with_write(|_| Ok(())).await.is_err());
        assert!(db.with_read(|_| Ok(())).await.is_err());
    }
}
