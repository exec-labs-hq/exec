//! Wiring follows committed content using rename only; stale directories are retained privately.
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::super::{
    checked_file::{DirectoryChain, Identity},
    file_io,
    host::errors,
};

/// Retained directory handles keep a later ancestor replacement out of every rename.
pub(super) struct WiringMove {
    source_parent: File,
    destination_parent: File,
    source: PathBuf,
    destination: PathBuf,
}

impl WiringMove {
    pub(super) fn capture(source: &Path, destination: &Path) -> Result<Self, ServiceError> {
        file_io::directory(source, false)?;
        if destination.symlink_metadata().is_ok() {
            file_io::directory(destination, false)?;
        }
        Ok(Self {
            source_parent: open_directory(source.parent().ok_or_else(errors::invalid)?)?,
            destination_parent: open_directory(destination.parent().ok_or_else(errors::invalid)?)?,
            source: PathBuf::from(source.file_name().ok_or_else(errors::invalid)?),
            destination: PathBuf::from(destination.file_name().ok_or_else(errors::invalid)?),
        })
    }

    pub(super) fn publish_new(&self) -> Result<(), ServiceError> {
        self.move_between(false)
    }

    pub(super) fn undo_new(&self) -> Result<(), ServiceError> {
        self.move_between(true)
    }

    fn move_between(&self, reverse: bool) -> Result<(), ServiceError> {
        let (from_parent, from, to_parent, to) = if reverse {
            (
                &self.destination_parent,
                &self.destination,
                &self.source_parent,
                &self.source,
            )
        } else {
            (
                &self.source_parent,
                &self.source,
                &self.destination_parent,
                &self.destination,
            )
        };
        rename(from_parent, from, to_parent, to)?;
        let _ = from_parent.sync_all();
        let _ = to_parent.sync_all();
        Ok(())
    }

    pub(super) fn publish(&self) -> Result<(), ServiceError> {
        match rename(
            &self.source_parent,
            &self.source,
            &self.destination_parent,
            &self.destination,
        ) {
            Ok(()) => return Ok(()),
            Err(error) if error.code == "name_taken" => {}
            Err(error) => return Err(error),
        }
        let retired = PathBuf::from(format!(".retired-{}", uuid::Uuid::new_v4()));
        rename(
            &self.destination_parent,
            &self.destination,
            &self.destination_parent,
            &retired,
        )?;
        rename(
            &self.source_parent,
            &self.source,
            &self.destination_parent,
            &self.destination,
        )?;
        let _ = self.destination_parent.sync_all();
        Ok(())
    }
}

pub(crate) fn move_wiring(source: &Path, destination: &Path) -> Result<(), ServiceError> {
    WiringMove::capture(source, destination)?.publish()
}

pub(crate) fn open_directory(path: &Path) -> Result<File, ServiceError> {
    let chain = DirectoryChain::capture(path)?;
    let expected = Identity::of(&path.symlink_metadata().map_err(|_| errors::invalid())?)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let handle = options.open(path).map_err(|_| errors::invalid())?;
    let metadata = handle.metadata().map_err(|_| errors::invalid())?;
    if !metadata.is_dir() || Identity::of(&metadata)? != expected {
        return Err(errors::invalid());
    }
    chain.verify()?;
    Ok(handle)
}

#[cfg(target_os = "macos")]
fn rename(
    source_parent: &File,
    source: &Path,
    destination_parent: &File,
    destination: &Path,
) -> Result<(), ServiceError> {
    use std::ffi::CString;
    use std::os::{fd::AsRawFd, unix::ffi::OsStrExt};
    let source = CString::new(source.as_os_str().as_bytes()).map_err(|_| errors::invalid())?;
    let destination =
        CString::new(destination.as_os_str().as_bytes()).map_err(|_| errors::invalid())?;
    // Relative names and retained ordinary-directory handles prevent ancestor-link traversal.
    let result = unsafe {
        libc::renameatx_np(
            source_parent.as_raw_fd(),
            source.as_ptr(),
            destination_parent.as_raw_fd(),
            destination.as_ptr(),
            libc::RENAME_EXCL,
        )
    };
    if result == 0 {
        return Ok(());
    }
    if std::io::Error::last_os_error().kind() == std::io::ErrorKind::AlreadyExists {
        return Err(ServiceError::new(
            "name_taken",
            "An item with that name already exists in this folder.",
            false,
        ));
    }
    Err(errors::unavailable())
}

#[cfg(not(target_os = "macos"))]
fn rename(_: &File, _: &Path, _: &File, _: &Path) -> Result<(), ServiceError> {
    Err(errors::unavailable())
}
