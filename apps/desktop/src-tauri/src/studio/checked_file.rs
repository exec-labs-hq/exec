//! Exact ordinary-file admission for trusted native exchange directories.
use std::fs::{File, Metadata};
use std::path::{Component, Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::{file_io, host::errors};

#[cfg_attr(test, derive(Debug))]
#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Identity {
    device: u64,
    inode: u64,
}

/// Serializable so a later process can compare a remembered stamp; equality is its only use.
#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Stamp {
    identity: Identity,
    bytes: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

#[derive(Clone)]
pub(crate) struct DirectoryChain {
    entries: Vec<(PathBuf, Identity)>,
}

pub(crate) struct CheckedFile {
    handle: File,
    pub(crate) path: PathBuf,
    pub(crate) parents: DirectoryChain,
    stamp: Stamp,
    opened: Metadata,
}

impl Identity {
    pub(crate) fn of(metadata: &Metadata) -> Result<Self, ServiceError> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Ok(Self {
                device: metadata.dev(),
                inode: metadata.ino(),
            })
        }
        #[cfg(not(unix))]
        {
            let _ = metadata;
            Err(errors::unavailable())
        }
    }
}

impl Stamp {
    pub(crate) fn of(metadata: &Metadata) -> Result<Self, ServiceError> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Ok(Self {
                identity: Identity::of(metadata)?,
                bytes: metadata.len(),
                modified: (metadata.mtime(), metadata.mtime_nsec()),
                changed: (metadata.ctime(), metadata.ctime_nsec()),
            })
        }
        #[cfg(not(unix))]
        {
            let _ = metadata;
            Err(errors::unavailable())
        }
    }
}

impl DirectoryChain {
    pub(crate) fn capture(directory: &Path) -> Result<Self, ServiceError> {
        if !directory.is_absolute() {
            return Err(errors::invalid());
        }
        let mut current = PathBuf::new();
        let mut entries = Vec::new();
        for component in directory.components() {
            match component {
                Component::RootDir | Component::Normal(_) => current.push(component),
                _ => return Err(errors::invalid()),
            }
            let metadata = current.symlink_metadata().map_err(|_| errors::invalid())?;
            if !metadata.is_dir() || metadata.file_type().is_symlink() {
                return Err(errors::invalid());
            }
            entries.push((current.clone(), Identity::of(&metadata)?));
        }
        let result = Self { entries };
        result.verify()?;
        Ok(result)
    }

    pub(crate) fn verify(&self) -> Result<(), ServiceError> {
        for (path, identity) in &self.entries {
            let metadata = path.symlink_metadata().map_err(|_| errors::invalid())?;
            if !metadata.is_dir()
                || metadata.file_type().is_symlink()
                || Identity::of(&metadata)? != *identity
            {
                return Err(errors::invalid());
            }
        }
        Ok(())
    }
}

impl CheckedFile {
    pub(crate) fn open(
        root: &Path,
        name: &Path,
        limit: usize,
        expected: Option<usize>,
    ) -> Result<Self, ServiceError> {
        let path = file_io::relative(root, name)?;
        let parents = DirectoryChain::capture(path.parent().ok_or_else(errors::invalid)?)?;
        let (handle, path, opened) = file_io::open_read(root, name, limit)?;
        if expected.is_some_and(|size| opened.len() != size as u64) {
            return Err(errors::invalid());
        }
        let stamp = Stamp::of(&opened)?;
        let result = Self {
            handle,
            path,
            parents,
            stamp,
            opened,
        };
        result.verify()?;
        Ok(result)
    }

    pub(crate) fn verify(&self) -> Result<(), ServiceError> {
        self.parents.verify()?;
        file_io::verify_handle(&self.handle, &self.path, &self.opened)?;
        let descriptor = self.handle.metadata().map_err(|_| errors::invalid())?;
        let path = self
            .path
            .symlink_metadata()
            .map_err(|_| errors::invalid())?;
        if !descriptor.is_file()
            || !path.is_file()
            || path.file_type().is_symlink()
            || Stamp::of(&descriptor)? != self.stamp
            || Stamp::of(&path)? != self.stamp
        {
            return Err(errors::invalid());
        }
        Ok(())
    }

    pub(crate) fn read(&self, limit: usize) -> Result<Vec<u8>, ServiceError> {
        self.verify()?;
        if self.stamp.bytes > limit as u64 {
            return Err(errors::too_large());
        }
        let bytes = super::checked_read::read(&self.handle, self.stamp.bytes)?;
        self.verify()?;
        Ok(bytes)
    }

    pub(crate) fn read_prefix(&self, max_bytes: usize) -> Result<Vec<u8>, ServiceError> {
        self.verify()?;
        let target = self.stamp.bytes.min(max_bytes as u64) as usize;
        let mut buf = vec![0_u8; target];
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileExt;
            let mut offset = 0;
            let mut interrupted = 0_u8;
            while offset < target {
                match self.handle.read_at(&mut buf[offset..], offset as u64) {
                    Ok(0) => return Err(errors::invalid()),
                    Ok(count) => {
                        interrupted = 0;
                        offset += count;
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => {
                        interrupted += 1;
                        if interrupted >= 8 {
                            return Err(errors::invalid());
                        }
                    }
                    Err(_) => return Err(errors::invalid()),
                }
            }
        }
        #[cfg(not(unix))]
        {
            return Err(errors::unavailable());
        }
        self.verify()?;
        Ok(buf)
    }

    /// Called only after confirmed consumption/completion or captured process exit.
    pub(crate) fn remove_owned(&self) -> Result<(), ServiceError> {
        self.parents.verify()?;
        file_io::verify_handle(&self.handle, &self.path, &self.opened)?;
        let descriptor = self.handle.metadata().map_err(|_| errors::invalid())?;
        if !descriptor.is_file() || Identity::of(&descriptor)? != Identity::of(&self.opened)? {
            return Err(errors::invalid());
        }
        std::fs::remove_file(&self.path).map_err(|_| errors::invalid())
    }

    pub(crate) fn bytes(&self) -> u64 {
        self.stamp.bytes
    }

    pub(crate) fn open_stream(&self) -> Result<File, ServiceError> {
        self.verify()?;
        self.handle.try_clone().map_err(|_| errors::invalid())
    }

    pub(crate) fn stamp(&self) -> Stamp {
        self.stamp
    }
}

#[cfg(test)]
mod tests;
