//! Private `0600` file I/O, atomic replacement, and advisory `flock` locking for `secrets_file`.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;

use ring::rand::{SecureRandom, SystemRandom};

use super::VaultError;

pub(super) fn verify_not_symlink(path: &Path) -> Result<(), VaultError> {
    if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(VaultError::InsecurePermissions);
    }
    Ok(())
}

pub(crate) fn read_private_file(path: &Path, max_bytes: u64) -> Result<Vec<u8>, VaultError> {
    let meta = fs::symlink_metadata(path).map_err(|_| VaultError::IoFailure)?;
    if !meta.file_type().is_file() {
        return Err(VaultError::InsecurePermissions);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            return Err(VaultError::InsecurePermissions);
        }
    }
    if meta.len() > max_bytes {
        return Err(VaultError::CorruptOrTampered);
    }
    #[cfg(unix)]
    let file = {
        use std::os::unix::fs::OpenOptionsExt;
        OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(path)
    }
    .map_err(|_| VaultError::IoFailure)?;
    #[cfg(not(unix))]
    let file = File::open(path).map_err(|_| VaultError::IoFailure)?;
    let mut buf = Vec::with_capacity(meta.len() as usize);
    file.take(max_bytes + 1)
        .read_to_end(&mut buf)
        .map_err(|_| VaultError::IoFailure)?;
    (buf.len() as u64 <= max_bytes)
        .then_some(buf)
        .ok_or(VaultError::CorruptOrTampered)
}

pub(crate) fn write_private_atomic(
    dir: &Path,
    target: &Path,
    bytes: &[u8],
) -> Result<(), VaultError> {
    verify_not_symlink(target)?;
    let mut suffix = [0u8; 8];
    SystemRandom::new()
        .fill(&mut suffix)
        .map_err(|_| VaultError::IoFailure)?;
    let hex: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
    let tmp = dir.join(format!(".tmp.{hex}"));
    let res = (|| {
        #[cfg(unix)]
        let mut f = {
            use std::os::unix::fs::OpenOptionsExt;
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW)
                .open(&tmp)
        }
        .map_err(|_| VaultError::IoFailure)?;
        #[cfg(not(unix))]
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|_| VaultError::IoFailure)?;
        f.write_all(bytes)
            .and_then(|()| f.sync_all())
            .and_then(|()| fs::rename(&tmp, target))
            .map_err(|_| VaultError::IoFailure)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

pub(crate) struct FileLock(File);

impl FileLock {
    pub(crate) fn acquire(path: &Path) -> Result<Self, VaultError> {
        verify_not_symlink(path)?;
        #[cfg(unix)]
        let f = {
            use std::os::fd::AsRawFd;
            use std::os::unix::fs::OpenOptionsExt;
            let f = OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW)
                .open(path)
                .map_err(|_| VaultError::IoFailure)?;
            if unsafe { libc::flock(f.as_raw_fd(), libc::LOCK_EX) } != 0 {
                return Err(VaultError::IoFailure);
            }
            f
        };
        #[cfg(not(unix))]
        let f = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .open(path)
            .map_err(|_| VaultError::IoFailure)?;
        Ok(Self(f))
    }
}

#[cfg(unix)]
impl Drop for FileLock {
    fn drop(&mut self) {
        use std::os::fd::AsRawFd;
        unsafe {
            let _ = libc::flock(self.0.as_raw_fd(), libc::LOCK_UN);
        }
    }
}
