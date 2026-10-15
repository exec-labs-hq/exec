//! Synced write handles close before publication; a read pin retains exact inode ownership.
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::{
    checked_file::{CheckedFile, DirectoryChain, Stamp},
    file_io,
    host::errors,
};

pub(crate) struct OwnedFile {
    checked: CheckedFile,
}

struct Created {
    handle: File,
    path: PathBuf,
    parents: DirectoryChain,
    keep: bool,
}

impl Drop for Created {
    fn drop(&mut self) {
        if self.keep {
            return;
        }
        // The still-open created descriptor prevents inode reuse during every error path.
        if let Ok(metadata) = self.handle.metadata() {
            if metadata.is_file()
                && self.parents.verify().is_ok()
                && file_io::verify_handle(&self.handle, &self.path, &metadata).is_ok()
            {
                let _ = std::fs::remove_file(&self.path);
            }
        }
    }
}

impl OwnedFile {
    pub(crate) fn create(root: &Path, name: &Path, bytes: &[u8]) -> Result<Self, ServiceError> {
        Self::create_with(root, name, bytes, |_| {})
    }

    fn create_with<F: FnOnce(&Path)>(
        root: &Path,
        name: &Path,
        bytes: &[u8],
        before_publish: F,
    ) -> Result<Self, ServiceError> {
        let path = file_io::relative(root, name)?;
        let parents = DirectoryChain::capture(path.parent().ok_or_else(errors::invalid)?)?;
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
        }
        let handle = options.open(&path).map_err(|_| errors::invalid())?;
        let mut created = Created {
            handle,
            path,
            parents,
            keep: false,
        };
        let opened = created.handle.metadata().map_err(|_| errors::invalid())?;
        created.parents.verify()?;
        file_io::verify_handle(&created.handle, &created.path, &opened)?;
        set_private_permissions(&created.handle)?;
        created
            .handle
            .write_all(bytes)
            .and_then(|_| created.handle.sync_all())
            .map_err(|_| errors::invalid())?;
        created.parents.verify()?;
        file_io::verify_handle(&created.handle, &created.path, &opened)?;
        let stamp = Stamp::of(&created.handle.metadata().map_err(|_| errors::invalid())?)?;
        // Admit the readonly descriptor before closing the writer, so its inode cannot be reused.
        let checked = CheckedFile::open(
            root,
            name,
            super::exchange_marker::MAX_BYTES,
            Some(bytes.len()),
        )?;
        if checked.stamp() != stamp {
            return Err(errors::invalid());
        }
        created.parents.verify()?;
        let owned = Self { checked };
        before_publish(&created.path);
        owned.verify()?;
        created.keep = true;
        drop(created);
        if let Err(error) = owned.verify() {
            let _ = owned.remove_after_settlement();
            return Err(error);
        }
        Ok(owned)
    }

    pub(crate) fn verify(&self) -> Result<(), ServiceError> {
        self.checked.verify()
    }

    /// Mere path absence is allowed only after separate proof of settlement or child exit.
    pub(crate) fn remove_after_settlement(&self) -> Result<(), ServiceError> {
        self.checked.parents.verify()?;
        match self.checked.path.symlink_metadata() {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(errors::invalid()),
            Ok(_) => self.checked.remove_owned(),
        }
    }

    pub(crate) fn path(&self) -> &Path {
        &self.checked.path
    }
}

fn set_private_permissions(handle: &File) -> Result<(), ServiceError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        handle
            .set_permissions(std::fs::Permissions::from_mode(0o600))
            .map_err(|_| errors::invalid())
    }
    #[cfg(not(unix))]
    {
        let _ = handle;
        Err(errors::unavailable())
    }
}

#[cfg(test)]
mod tests;
