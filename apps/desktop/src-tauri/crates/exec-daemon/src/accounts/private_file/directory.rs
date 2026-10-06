use super::PrivateFileError;
use std::ffi::{CString, OsStr};
use std::fs::File;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path};

pub(super) fn name(value: &OsStr) -> Result<CString, PrivateFileError> {
    CString::new(value.as_bytes()).map_err(|_| PrivateFileError::Invalid)
}

pub(super) fn io_error(error: std::io::Error) -> PrivateFileError {
    match error.raw_os_error() {
        Some(libc::ELOOP | libc::ENOTDIR) => PrivateFileError::Invalid,
        _ => PrivateFileError::Unavailable,
    }
}

pub(super) fn open_at(
    parent: &File,
    name: &CString,
    flags: i32,
    mode: libc::mode_t,
) -> Result<File, std::io::Error> {
    let descriptor = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            flags,
            mode as libc::c_uint,
        )
    };
    if descriptor < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_fd(descriptor) })
}

fn trusted_parent(directory: &File) -> Result<(), PrivateFileError> {
    let metadata = directory.metadata().map_err(io_error)?;
    let owner = unsafe { libc::geteuid() };
    let trusted_sticky = metadata.uid() == 0 && metadata.mode() & 0o1000 != 0;
    if !metadata.is_dir()
        || (metadata.uid() != owner && metadata.uid() != 0)
        || (metadata.mode() & 0o022 != 0 && !trusted_sticky)
    {
        return Err(PrivateFileError::Invalid);
    }
    Ok(())
}

pub(super) fn open_private_directory(root: &Path) -> Result<File, PrivateFileError> {
    if !root.is_absolute() || root == Path::new("/") {
        return Err(PrivateFileError::Invalid);
    }
    let mut directory = File::open("/").map_err(io_error)?;
    for component in root.components() {
        let Component::Normal(component) = component else {
            if component == Component::RootDir {
                continue;
            }
            return Err(PrivateFileError::Invalid);
        };
        trusted_parent(&directory)?;
        let component = name(component)?;
        let flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
        directory = match open_at(&directory, &component, flags, 0) {
            Ok(next) => next,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let created =
                    unsafe { libc::mkdirat(directory.as_raw_fd(), component.as_ptr(), 0o700) };
                if created != 0 {
                    let error = std::io::Error::last_os_error();
                    if error.kind() != std::io::ErrorKind::AlreadyExists {
                        return Err(io_error(error));
                    }
                }
                directory.sync_all().map_err(io_error)?;
                open_at(&directory, &component, flags, 0).map_err(io_error)?
            }
            Err(error) => return Err(io_error(error)),
        };
    }
    let metadata = directory.metadata().map_err(io_error)?;
    if metadata.uid() != unsafe { libc::geteuid() } || !metadata.is_dir() {
        return Err(PrivateFileError::Invalid);
    }
    if metadata.mode() & 0o777 != 0o700 {
        if unsafe { libc::fchmod(directory.as_raw_fd(), 0o700) } != 0 {
            return Err(PrivateFileError::Unavailable);
        }
        directory.sync_all().map_err(io_error)?;
    }
    super::acl::validate(&directory)?;
    Ok(directory)
}
