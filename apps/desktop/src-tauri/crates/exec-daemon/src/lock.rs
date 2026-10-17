//! Exclusive ownership of the daemon's data root.
//!
//! Exactly one `execd` owns SQLite, artifacts, and reconciliation for a given
//! data root. The OS releases the lock automatically if the process exits, so
//! a crash never strands a stale marker. In M6 this guards a temporary root;
//! M7 points it at the production root and removes Store ownership from the
//! GUI so two processes can never hold the same SQLite lock.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;

#[cfg(unix)]
use std::os::fd::AsRawFd;

/// Held for the daemon's lifetime. Dropping it releases the OS lock.
#[derive(Debug)]
pub struct DataRootLock {
    file: File,
}

#[cfg(unix)]
impl Drop for DataRootLock {
    fn drop(&mut self) {
        let _ = unsafe { libc::flock(self.file.as_raw_fd(), libc::LOCK_UN) };
    }
}

#[derive(Debug)]
pub enum DataRootLockError {
    AlreadyOwned,
    Io(io::Error),
}

impl std::fmt::Display for DataRootLockError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::AlreadyOwned => write!(formatter, "another execd already owns this data root"),
            Self::Io(error) => write!(formatter, "could not acquire the data root lock: {error}"),
        }
    }
}

impl std::error::Error for DataRootLockError {}

impl From<io::Error> for DataRootLockError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl DataRootLock {
    pub fn acquire(data_root: &Path) -> Result<Self, DataRootLockError> {
        std::fs::create_dir_all(data_root)?;
        let path = data_root.join("execd.lock");
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)?;
        #[cfg(unix)]
        {
            // A non-blocking exclusive advisory lock. EWOULDBLOCK means a live
            // peer holds it; anything else is a real IO failure.
            let result = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
            if result != 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() == Some(libc::EWOULDBLOCK) {
                    return Err(DataRootLockError::AlreadyOwned);
                }
                return Err(DataRootLockError::Io(error));
            }
        }
        Ok(Self { file })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_root() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "execd-lock-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_second_acquire_on_the_same_root_is_refused() {
        let root = scratch_root();
        let first = DataRootLock::acquire(&root).unwrap();
        let second = DataRootLock::acquire(&root);
        assert!(matches!(second, Err(DataRootLockError::AlreadyOwned)));
        // Simulate a concurrent `fork()` holding a duplicate descriptor to the
        // same open file description until `execve()` closes `O_CLOEXEC` fds.
        #[cfg(unix)]
        let inherited_fd = unsafe { libc::dup(first.file.as_raw_fd()) };
        drop(first);
        // After the owner drops, the root can be locked again immediately.
        assert!(DataRootLock::acquire(&root).is_ok());
        #[cfg(unix)]
        if inherited_fd >= 0 {
            unsafe {
                libc::close(inherited_fd);
            }
        }
    }
}
