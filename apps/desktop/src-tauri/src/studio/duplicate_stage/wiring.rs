//! Each duplicate owns private wiring until its content wins no-replace publication.
use std::fs::File;
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use crate::studio::{authority::Grant, checked_file::Identity, files, host::errors};

pub(super) struct WiringStage {
    pub(super) directory: PathBuf,
    parent: File,
    handle: File,
    identity: Identity,
}

impl WiringStage {
    pub(super) fn create(
        grant: &Grant,
        saved_root: files::Root,
        token: &str,
    ) -> Result<Self, ServiceError> {
        let directory = files::wiring_stage_in(grant, saved_root, token)?;
        // Admission failure leaves this private directory intact: its path cannot authorize cleanup.
        let parent = files::open_directory(directory.parent().ok_or_else(errors::invalid)?)?;
        let handle = files::open_directory(&directory)?;
        let identity = Identity::of(&handle.metadata().map_err(|_| errors::invalid())?)?;
        Ok(Self {
            directory,
            parent,
            handle,
            identity,
        })
    }

    pub(super) fn publish(&self, slug: &str) {
        let Some(parent) = self.directory.parent() else {
            return;
        };
        // Content is already committed. Wiring failure must not invalidate that successful copy.
        let _ = files::move_wiring(&self.directory, &parent.join(slug));
    }

    pub(super) fn cleanup(&self) -> Result<(), ServiceError> {
        let metadata = self
            .directory
            .symlink_metadata()
            .map_err(|_| errors::invalid())?;
        if !metadata.is_dir()
            || metadata.file_type().is_symlink()
            || Identity::of(&metadata)? != self.identity
        {
            return Err(errors::invalid());
        }
        // The copy's history is files in `generations/`, one level deep. Every removal is relative to a
        // retained handle, so cancellation cannot turn an ancestor swap into deletion elsewhere.
        for entry in entries(&self.directory)? {
            let name = entry.file_name();
            let kind = entry.file_type().map_err(|_| errors::unavailable())?;
            if kind.is_dir() {
                let folder = files::open_directory(&self.directory.join(&name))?;
                for file in entries(&self.directory.join(&name))? {
                    unlink(&folder, Path::new(&file.file_name()), false)?;
                }
                unlink(&self.handle, Path::new(&name), true)?;
            } else {
                unlink(&self.handle, Path::new(&name), false)?;
            }
        }
        unlink(
            &self.parent,
            Path::new(self.directory.file_name().ok_or_else(errors::invalid)?),
            true,
        )
    }
}

/// A bounded listing: one canvas keeps at most 10,000 history records, plus write temporaries.
fn entries(directory: &Path) -> Result<Vec<std::fs::DirEntry>, ServiceError> {
    std::fs::read_dir(directory)
        .map_err(|_| errors::unavailable())?
        .take(10_100)
        .collect::<Result<_, _>>()
        .map_err(|_| errors::unavailable())
}

#[cfg(unix)]
fn unlink(parent: &File, name: &Path, directory: bool) -> Result<(), ServiceError> {
    use std::ffi::CString;
    use std::os::{fd::AsRawFd, unix::ffi::OsStrExt};
    let name = CString::new(name.as_os_str().as_bytes()).map_err(|_| errors::invalid())?;
    let flags = if directory { libc::AT_REMOVEDIR } else { 0 };
    let result = unsafe { libc::unlinkat(parent.as_raw_fd(), name.as_ptr(), flags) };
    if result == 0 {
        Ok(())
    } else {
        Err(errors::unavailable())
    }
}

#[cfg(not(unix))]
fn unlink(_: &File, _: &Path, _: bool) -> Result<(), ServiceError> {
    Err(errors::unavailable())
}
