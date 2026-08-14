//! Exclusive ownership of Exec's writable local data root.
//!
//! One process owns SQLite, artifact staging, and startup reconciliation.
//! The operating system releases the lock if the process exits unexpectedly,
//! so a stale marker file never prevents a later clean start.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;

#[cfg(unix)]
use std::os::fd::AsRawFd;
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
#[cfg(windows)]
use std::os::windows::fs::OpenOptionsExt;

#[derive(Debug)]
pub(crate) struct InstanceLock {
    file: File,
}

#[derive(Debug)]
pub(crate) enum InstanceLockError {
    AlreadyRunning,
    Io(io::Error),
}

impl std::fmt::Display for InstanceLockError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::AlreadyRunning => write!(formatter, "Exec is already open."),
            Self::Io(_) => write!(formatter, "Exec could not open its local data."),
        }
    }
}

impl std::error::Error for InstanceLockError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::AlreadyRunning => None,
            Self::Io(error) => Some(error),
        }
    }
}

impl InstanceLock {
    pub(crate) fn acquire(data_root: &Path) -> Result<Self, InstanceLockError> {
        std::fs::create_dir_all(data_root).map_err(InstanceLockError::Io)?;
        let path = data_root.join("exec.instance.lock");
        let file = open_lock_file(&path).map_err(InstanceLockError::Io)?;
        try_lock(&file).map_err(|error| {
            if is_contended(&error) {
                InstanceLockError::AlreadyRunning
            } else {
                InstanceLockError::Io(error)
            }
        })?;
        Ok(Self { file })
    }
}

impl Drop for InstanceLock {
    fn drop(&mut self) {
        unlock(&self.file);
    }
}

#[cfg(unix)]
fn open_lock_file(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(path)
}

#[cfg(windows)]
fn open_lock_file(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .open(path)
}

#[cfg(not(any(unix, windows)))]
fn open_lock_file(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(path)
}

#[cfg(unix)]
fn try_lock(file: &File) -> io::Result<()> {
    let result = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn try_lock(_file: &File) -> io::Result<()> {
    // `open_lock_file` uses Windows `share_mode(0)`, so opening the guard is
    // already the exclusive, process-lifetime lock. There is no second syscall
    // to perform here; this function only keeps the platform call site uniform.
    Ok(())
}

#[cfg(not(any(unix, windows)))]
fn try_lock(_file: &File) -> io::Result<()> {
    Ok(())
}

#[cfg(unix)]
fn unlock(file: &File) {
    let _ = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_UN) };
}

#[cfg(not(unix))]
fn unlock(_file: &File) {}

fn is_contended(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::PermissionDenied
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    fn temporary_root() -> PathBuf {
        std::env::temp_dir().join(format!("exec-instance-lock-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn ownership_is_exclusive_until_the_owner_drops() {
        let root = temporary_root();
        let first = InstanceLock::acquire(&root).unwrap();

        assert!(matches!(
            InstanceLock::acquire(&root),
            Err(InstanceLockError::AlreadyRunning)
        ));

        drop(first);
        let second = InstanceLock::acquire(&root).unwrap();
        assert!(root.join("exec.instance.lock").exists());
        drop(second);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn process_probe() {
        let Ok(root) = std::env::var("EXEC_INSTANCE_LOCK_PROBE_ROOT") else {
            return;
        };
        let expected = std::env::var("EXEC_INSTANCE_LOCK_PROBE_EXPECT")
            .expect("probe expectation is required");
        let acquired = InstanceLock::acquire(Path::new(&root)).is_ok();
        assert_eq!(acquired, expected == "acquired");
    }

    #[test]
    fn ownership_is_exclusive_across_processes_and_recovers_after_exit() {
        let root = temporary_root();
        let owner = InstanceLock::acquire(&root).unwrap();

        run_process_probe(&root, "denied");
        drop(owner);
        run_process_probe(&root, "acquired");

        std::fs::remove_dir_all(root).unwrap();
    }

    fn run_process_probe(root: &Path, expectation: &str) {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "instance_lock::tests::process_probe",
                "--nocapture",
            ])
            .env("EXEC_INSTANCE_LOCK_PROBE_ROOT", root)
            .env("EXEC_INSTANCE_LOCK_PROBE_EXPECT", expectation)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let status = 'wait: loop {
            match child.try_wait().unwrap() {
                Some(status) => break status,
                None if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(5)),
                None => {
                    child.kill().unwrap();
                    loop {
                        if let Some(status) = child.try_wait().unwrap() {
                            break 'wait status;
                        }
                        std::thread::sleep(Duration::from_millis(5));
                    }
                }
            }
        };
        let mut stderr = String::new();
        child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut stderr)
            .unwrap();
        assert!(status.success(), "lock probe failed: {stderr}",);
    }

    #[cfg(unix)]
    #[test]
    fn lock_file_is_private() {
        use std::os::unix::fs::PermissionsExt;

        let root = temporary_root();
        let owner = InstanceLock::acquire(&root).unwrap();
        let mode = std::fs::metadata(root.join("exec.instance.lock"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
        drop(owner);
        std::fs::remove_dir_all(root).unwrap();
    }
}
