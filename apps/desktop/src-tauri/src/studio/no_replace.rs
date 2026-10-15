//! No-replace publication copied from exec-domain/src/fs/entries.rs.
use std::path::Path;

use exec_domain::reliability::ServiceError;

fn fs_error(message: impl Into<String>) -> ServiceError {
    ServiceError::new("io_failed", message, true)
}

#[cfg(target_os = "macos")]
pub(crate) fn publish(source: &Path, destination: &Path) -> Result<(), ServiceError> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let source = CString::new(source.as_os_str().as_bytes())
        .map_err(|_| fs_error("The item could not be renamed."))?;
    let destination = CString::new(destination.as_os_str().as_bytes())
        .map_err(|_| fs_error("The item could not be renamed."))?;
    // `RENAME_EXCL` gives rename the only behaviour this UI can safely promise:
    // a destination created by somebody else is never overwritten.
    let result =
        unsafe { libc::renamex_np(source.as_ptr(), destination.as_ptr(), libc::RENAME_EXCL) };
    if result == 0 {
        Ok(())
    } else if std::io::Error::last_os_error().kind() == std::io::ErrorKind::AlreadyExists {
        Err(ServiceError::new(
            "name_taken",
            "An item with that name already exists in this folder.",
            false,
        ))
    } else {
        Err(fs_error("The item could not be renamed."))
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn publish(_source: &Path, _destination: &Path) -> Result<(), ServiceError> {
    Err(ServiceError::new(
        "unavailable",
        "Renaming files is not available on this device.",
        false,
    ))
}
