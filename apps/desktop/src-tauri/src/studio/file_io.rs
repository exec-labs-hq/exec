//! Bounded no-follow file handles; checked pathname and inode before and after access.
use std::fs::{File, Metadata, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

use exec_domain::reliability::ServiceError;

fn invalid() -> ServiceError {
    ServiceError::new(
        "invalid_arguments",
        "This canvas file is unavailable.",
        false,
    )
}

pub(crate) fn directory(path: &Path, create: bool) -> Result<PathBuf, ServiceError> {
    if !path.is_absolute() {
        return Err(invalid());
    }
    let mut current = PathBuf::new();
    for component in path.components() {
        match component {
            Component::RootDir => current.push(component),
            Component::Normal(name) => {
                current.push(name);
                if create {
                    match std::fs::create_dir(&current) {
                        Ok(()) => {}
                        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                        Err(_) => return Err(invalid()),
                    }
                }
                let metadata = current.symlink_metadata().map_err(|_| invalid())?;
                if !metadata.is_dir() || metadata.file_type().is_symlink() {
                    return Err(invalid());
                }
            }
            _ => return Err(invalid()),
        }
    }
    Ok(current)
}

pub(crate) fn relative(root: &Path, name: &Path) -> Result<PathBuf, ServiceError> {
    if name.is_absolute()
        || name
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(invalid());
    }
    let path = root.join(name);
    directory(path.parent().ok_or_else(invalid)?, false)?;
    if let Ok(metadata) = path.symlink_metadata() {
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err(invalid());
        }
    }
    Ok(path)
}

pub(crate) fn read(root: &Path, name: &Path, limit: usize) -> Result<Vec<u8>, ServiceError> {
    let (handle, path, opened) = open_read(root, name, limit)?;
    let mut bytes = Vec::with_capacity((opened.len() as usize).min(64 * 1024));
    (&handle)
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| invalid())?;
    if bytes.len() > limit {
        return Err(ServiceError::new(
            "too_large",
            "This canvas file is too large.",
            false,
        ));
    }
    verify_handle(&handle, &path, &opened)?;
    if bytes.len() as u64 != opened.len()
        || !same_contents(&opened, &handle.metadata().map_err(|_| invalid())?)
    {
        return Err(invalid());
    }
    Ok(bytes)
}

pub(crate) fn open_read(
    root: &Path,
    name: &Path,
    limit: usize,
) -> Result<(File, PathBuf, Metadata), ServiceError> {
    let path = relative(root, name)?;
    let expected = path.symlink_metadata().map_err(|_| invalid())?;
    if !expected.is_file() || expected.file_type().is_symlink() {
        return Err(invalid());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK);
    }
    let handle = options.open(&path).map_err(|_| invalid())?;
    let opened = handle.metadata().map_err(|_| invalid())?;
    if !opened.is_file() || opened.len() > limit as u64 || !same_inode(&expected, &opened) {
        return Err(invalid());
    }
    verify_handle(&handle, &path, &opened)?;
    Ok((handle, path, opened))
}

pub(crate) fn verify_handle(
    handle: &File,
    path: &Path,
    opened: &Metadata,
) -> Result<(), ServiceError> {
    directory(path.parent().ok_or_else(invalid)?, false)?;
    let current = path.symlink_metadata().map_err(|_| invalid())?;
    if !current.is_file() || current.file_type().is_symlink() || !same_inode(opened, &current) {
        return Err(invalid());
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::{ffi::OsStrExt, io::AsRawFd};
        let mut buffer = [0_u8; libc::PATH_MAX as usize];
        // F_GETPATH names the opened descriptor, closing the parent-swap race during open.
        let result = unsafe {
            libc::fcntl(
                handle.as_raw_fd(),
                libc::F_GETPATH,
                buffer.as_mut_ptr().cast::<libc::c_char>(),
            )
        };
        let end = buffer
            .iter()
            .position(|byte| *byte == 0)
            .ok_or_else(invalid)?;
        if result == -1 || &buffer[..end] != path.as_os_str().as_bytes() {
            return Err(invalid());
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = handle;
    Ok(())
}

fn same_inode(left: &Metadata, right: &Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        left.dev() == right.dev() && left.ino() == right.ino()
    }
    #[cfg(not(unix))]
    {
        let _ = (left, right);
        false
    }
}

fn same_contents(left: &Metadata, right: &Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        same_inode(left, right)
            && left.len() == right.len()
            && left.mtime() == right.mtime()
            && left.mtime_nsec() == right.mtime_nsec()
            && left.ctime() == right.ctime()
            && left.ctime_nsec() == right.ctime_nsec()
    }
    #[cfg(not(unix))]
    {
        let _ = (left, right);
        false
    }
}

pub(crate) fn write_exclusive(root: &Path, name: &Path, bytes: &[u8]) -> Result<(), ServiceError> {
    let path = relative(root, name)?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let mut handle = options.open(&path).map_err(|_| invalid())?;
    let opened = handle.metadata().map_err(|_| invalid())?;
    let result = (|| {
        verify_handle(&handle, &path, &opened)?;
        handle
            .write_all(bytes)
            .and_then(|_| handle.sync_all())
            .map_err(|_| invalid())?;
        verify_handle(&handle, &path, &opened)
    })();
    drop(handle);
    if result.is_err() {
        // Remove only the inode created by this call; a replacement belongs to someone else.
        if path
            .symlink_metadata()
            .is_ok_and(|metadata| same_inode(&metadata, &opened))
        {
            let _ = std::fs::remove_file(&path);
        }
    }
    result
}
