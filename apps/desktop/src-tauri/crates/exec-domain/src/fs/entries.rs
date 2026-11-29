use std::path::Path;

use crate::reliability::ServiceError;

use super::{fs_error, sync_parent_directory, FileEntry, FileEntryKind};

pub fn workspace_entry_name(name: &str) -> Result<&str, ServiceError> {
    let requested = name.trim();
    if requested.is_empty()
        || requested != name
        || requested.len() > 255
        || requested == "."
        || requested == ".."
        || requested.eq_ignore_ascii_case(".git")
        || requested.ends_with('.')
        || requested.chars().any(|character| {
            character.is_control()
                || matches!(
                    character,
                    '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
                )
        })
        || has_windows_reserved_stem(requested)
    {
        return Err(ServiceError::new(
            "invalid_name",
            "Use a short name without folder characters.",
            false,
        ));
    }
    Ok(requested)
}

pub fn workspace_file_entry(path: &Path) -> Result<FileEntry, ServiceError> {
    let metadata = path
        .symlink_metadata()
        .map_err(|_| fs_error("The file is no longer available."))?;
    let kind = if metadata.is_dir() {
        FileEntryKind::Folder
    } else if metadata.is_file() {
        FileEntryKind::File
    } else {
        return Err(ServiceError::new(
            "invalid_file",
            "Choose a file or folder from the workspace.",
            false,
        ));
    };
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| fs_error("The file name is unavailable."))?;
    Ok(FileEntry {
        name: name.to_owned(),
        path: path.to_string_lossy().into_owned(),
        kind,
    })
}

pub fn create_workspace_entry_in_directory(
    parent: &Path,
    name: &str,
    kind: FileEntryKind,
) -> Result<FileEntry, ServiceError> {
    let destination = parent.join(workspace_entry_name(name)?);
    let created = match kind {
        FileEntryKind::File => std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
            .and_then(|file| file.sync_all()),
        FileEntryKind::Folder => std::fs::create_dir(&destination),
    };
    match created {
        Ok(()) => {
            sync_parent_directory(parent);
            workspace_file_entry(&destination)
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Err(ServiceError::new(
            "name_taken",
            "An item with that name already exists in this folder.",
            false,
        )),
        Err(_) => Err(fs_error("The item could not be created.")),
    }
}

#[cfg(target_os = "macos")]
fn rename_workspace_entry_without_replacing(
    source: &Path,
    destination: &Path,
) -> Result<(), ServiceError> {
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

#[cfg(target_os = "linux")]
fn rename_workspace_entry_without_replacing(
    source: &Path,
    destination: &Path,
) -> Result<(), ServiceError> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let source = CString::new(source.as_os_str().as_bytes())
        .map_err(|_| fs_error("The item could not be renamed."))?;
    let destination = CString::new(destination.as_os_str().as_bytes())
        .map_err(|_| fs_error("The item could not be renamed."))?;
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            source.as_ptr(),
            libc::AT_FDCWD,
            destination.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result == 0 {
        return Ok(());
    }
    let error = std::io::Error::last_os_error();
    if error.kind() == std::io::ErrorKind::AlreadyExists
        || error.raw_os_error() == Some(libc::EEXIST)
    {
        Err(ServiceError::new(
            "name_taken",
            "An item with that name already exists in this folder.",
            false,
        ))
    } else {
        Err(fs_error("The item could not be renamed."))
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn rename_workspace_entry_without_replacing(
    _source: &Path,
    _destination: &Path,
) -> Result<(), ServiceError> {
    Err(ServiceError::new(
        "unavailable",
        "Renaming files is not available on this device.",
        false,
    ))
}

pub fn rename_workspace_entry_in_place(
    source: &Path,
    name: &str,
) -> Result<FileEntry, ServiceError> {
    let destination = source
        .parent()
        .ok_or_else(|| fs_error("The item has no parent folder."))?
        .join(workspace_entry_name(name)?);
    if destination == source {
        return workspace_file_entry(source);
    }
    rename_workspace_entry_without_replacing(source, &destination)?;
    sync_parent_directory(source.parent().expect("checked above"));
    workspace_file_entry(&destination)
}

/** Windows reserves these names regardless of a trailing extension. */
pub fn has_windows_reserved_stem(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|number| {
                matches!(number, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9")
            })
}
