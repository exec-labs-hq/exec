use super::directory::{io_error, name, open_at, open_private_directory};
use super::PrivateFileError;
use std::ffi::CString;
use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::time::{Duration, Instant};

const MAX_BYTES: usize = 1024 * 1024;
const NO_FOLLOW: i32 = libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK;

pub struct PrivateDirectory {
    directory: File,
}
pub struct PrivateLock {
    file: File,
}

impl Drop for PrivateLock {
    fn drop(&mut self) {
        let _ = unsafe { libc::flock(self.file.as_raw_fd(), libc::LOCK_UN) };
    }
}

fn checked_name(value: &str) -> Result<CString, PrivateFileError> {
    if value.is_empty()
        || value.len() > 128
        || matches!(value, "." | "..")
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        return Err(PrivateFileError::Invalid);
    }
    name(value.as_ref())
}

fn validate(file: &File, maximum: usize) -> Result<(), PrivateFileError> {
    if validate_metadata(file, maximum)?.mode() & 0o777 != 0o600 {
        return Err(PrivateFileError::Invalid);
    }
    super::acl::validate(file)
}

fn validate_metadata(file: &File, maximum: usize) -> Result<std::fs::Metadata, PrivateFileError> {
    let metadata = file.metadata().map_err(io_error)?;
    if !metadata.is_file()
        || metadata.nlink() != 1
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.len() > maximum as u64
    {
        return Err(PrivateFileError::Invalid);
    }
    Ok(metadata)
}

impl PrivateDirectory {
    pub fn open(root: &Path) -> Result<Self, PrivateFileError> {
        Ok(Self {
            directory: open_private_directory(root)?,
        })
    }
    fn existing(&self, name: &CString, maximum: usize) -> Result<Option<File>, PrivateFileError> {
        match open_at(&self.directory, name, libc::O_RDONLY | NO_FOLLOW, 0) {
            Ok(file) => {
                validate(&file, maximum)?;
                Ok(Some(file))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(io_error(error)),
        }
    }
    pub fn read(
        &self,
        filename: &str,
        maximum: usize,
    ) -> Result<Option<Vec<u8>>, PrivateFileError> {
        if maximum == 0 || maximum > MAX_BYTES {
            return Err(PrivateFileError::Invalid);
        }
        let Some(file) = self.existing(&checked_name(filename)?, maximum)? else {
            return Ok(None);
        };
        let mut contents = Vec::new();
        file.take(maximum as u64 + 1)
            .read_to_end(&mut contents)
            .map_err(io_error)?;
        if contents.len() > maximum {
            return Err(PrivateFileError::Invalid);
        }
        Ok(Some(contents))
    }
    pub fn write(
        &self,
        filename: &str,
        bytes: &[u8],
        maximum: usize,
    ) -> Result<(), PrivateFileError> {
        self.write_inner(filename, bytes, maximum, false)
    }
    /// Explicit recovery only: replace the leaf without opening its old inode.
    /// The verified parent, new inode permissions, ACLs and durability still apply.
    pub fn reset_write(
        &self,
        filename: &str,
        bytes: &[u8],
        maximum: usize,
    ) -> Result<(), PrivateFileError> {
        self.write_inner(filename, bytes, maximum, true)
    }
    fn write_inner(
        &self,
        filename: &str,
        bytes: &[u8],
        maximum: usize,
        reset: bool,
    ) -> Result<(), PrivateFileError> {
        if maximum == 0 || maximum > MAX_BYTES || bytes.len() > maximum {
            return Err(PrivateFileError::Invalid);
        }
        let target = checked_name(filename)?;
        if !reset {
            self.existing(&target, maximum)?;
        }
        let temporary = checked_name(&format!(".private-{}.tmp", uuid::Uuid::new_v4()))?;
        let result = (|| {
            let mut file = open_at(
                &self.directory,
                &temporary,
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | NO_FOLLOW,
                0o600,
            )
            .map_err(io_error)?;
            if unsafe { libc::fchmod(file.as_raw_fd(), 0o600) } != 0 {
                return Err(PrivateFileError::Unavailable);
            }
            validate(&file, maximum)?;
            file.write_all(bytes).map_err(io_error)?;
            file.sync_all().map_err(io_error)?;
            if !reset {
                self.existing(&target, maximum)?;
            }
            if unsafe {
                libc::renameat(
                    self.directory.as_raw_fd(),
                    temporary.as_ptr(),
                    self.directory.as_raw_fd(),
                    target.as_ptr(),
                )
            } != 0
            {
                return Err(io_error(std::io::Error::last_os_error()));
            }
            self.directory.sync_all().map_err(io_error)
        })();
        if result.is_err() {
            unsafe { libc::unlinkat(self.directory.as_raw_fd(), temporary.as_ptr(), 0) };
        }
        result
    }
    pub fn delete(&self, filename: &str) -> Result<(), PrivateFileError> {
        let name = checked_name(filename)?;
        if self.existing(&name, MAX_BYTES)?.is_none() {
            return Ok(());
        }
        self.unlink_leaf(&name)
    }
    /// Explicit recovery only: unlink this directory entry, never its target.
    /// Directories are not removed recursively and symlinks are never followed.
    pub fn reset_delete(&self, filename: &str) -> Result<(), PrivateFileError> {
        self.unlink_leaf(&checked_name(filename)?)
    }
    fn unlink_leaf(&self, name: &CString) -> Result<(), PrivateFileError> {
        if unsafe { libc::unlinkat(self.directory.as_raw_fd(), name.as_ptr(), 0) } != 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() != std::io::ErrorKind::NotFound {
                return Err(io_error(error));
            }
        }
        self.directory.sync_all().map_err(io_error)
    }
    pub fn lock(&self, filename: &str, timeout: Duration) -> Result<PrivateLock, PrivateFileError> {
        if timeout > Duration::from_secs(2) {
            return Err(PrivateFileError::Invalid);
        }
        let filename = checked_name(filename)?;
        let file = open_at(
            &self.directory,
            &filename,
            libc::O_RDWR | libc::O_CREAT | NO_FOLLOW,
            0o600,
        )
        .map_err(io_error)?;
        // Repair only an empty, owned, single-link regular lock. Never replace
        // its inode: another process may already hold a lock on this file.
        if validate_metadata(&file, 0)?.mode() & 0o777 != 0o600 {
            super::acl::validate(&file)?;
            if unsafe { libc::fchmod(file.as_raw_fd(), 0o600) } != 0 {
                return Err(io_error(std::io::Error::last_os_error()));
            }
            file.sync_all().map_err(io_error)?;
        }
        validate(&file, 0)?;
        let deadline = Instant::now() + timeout;
        loop {
            if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
                return Ok(PrivateLock { file });
            }
            let error = std::io::Error::last_os_error();
            if error.kind() != std::io::ErrorKind::WouldBlock
                && error.kind() != std::io::ErrorKind::Interrupted
            {
                return Err(io_error(error));
            }
            if Instant::now() >= deadline {
                return Err(PrivateFileError::Unavailable);
            }
            std::thread::sleep(
                Duration::from_millis(5).min(deadline.saturating_duration_since(Instant::now())),
            );
        }
    }
}
