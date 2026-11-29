//! One file pinned by a no-follow descriptor walk, with its parent directory held open.
//!
//! The hash, metadata and permissions all come from the pinned descriptor. A replacement is
//! written beside the file with `openat`, and committed with `renameat`, both anchored to the held
//! parent descriptor. A parent folder swapped for a link afterwards cannot redirect either step.
use std::path::Path;

use super::handle::{read_open_file, HandleRead};

#[cfg(unix)]
pub use unix::{pin_regular_file, try_pin_regular_file, PinnedFile};

#[cfg(not(unix))]
pub fn pin_regular_file(_root: &Path, _relative: &Path) -> Option<PinnedFile> {
    None
}

#[cfg(not(unix))]
pub fn try_pin_regular_file(_root: &Path, _relative: &Path) -> std::io::Result<PinnedFile> {
    Err(std::io::ErrorKind::Unsupported.into())
}

#[cfg(not(unix))]
pub struct PinnedFile;

#[cfg(not(unix))]
impl PinnedFile {
    pub fn copy_bounded(
        &mut self,
        _max: u64,
        _out: &mut impl std::io::Write,
    ) -> std::io::Result<u64> {
        Err(std::io::ErrorKind::Unsupported.into())
    }

    pub fn read(&mut self, _relative: &Path) -> Option<HandleRead> {
        None
    }
    pub fn identity(&self) -> Option<(u64, u64, u64, u128)> {
        None
    }
    pub fn replace(
        &self,
        _content: &str,
        _before_commit: &dyn Fn() -> Result<(), crate::reliability::ServiceError>,
    ) -> Result<(), crate::reliability::ServiceError> {
        Err(crate::reliability::ServiceError::new(
            "unsupported",
            "Saving is not available on this platform.",
            false,
        ))
    }
}

#[cfg(unix)]
mod unix {
    use super::*;
    use crate::fs::library::directory::Directory;
    use crate::reliability::ServiceError;
    use std::ffi::{CString, OsStr};
    use std::fs::File;
    use std::io::Write;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::MetadataExt;

    /// Identity and change stamp of the pinned inode. `ctime` cannot be set back by a program.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Stamp {
        dev: u64,
        ino: u64,
        size: u64,
        mtime: (i64, i64),
        ctime: (i64, i64),
    }

    fn stamp_of(metadata: &std::fs::Metadata) -> Stamp {
        Stamp {
            dev: metadata.dev(),
            ino: metadata.ino(),
            size: metadata.len(),
            mtime: (metadata.mtime(), metadata.mtime_nsec()),
            ctime: (metadata.ctime(), metadata.ctime_nsec()),
        }
    }

    pub struct PinnedFile {
        parent: Directory,
        name: CString,
        file: File,
        read_at: Option<Stamp>,
    }

    fn conflict() -> ServiceError {
        ServiceError::new(
            "conflict",
            "The file changed on disk. Reopen it before saving.",
            false,
        )
    }

    fn failed() -> ServiceError {
        ServiceError::new("io_failed", "The file could not be saved.", true)
    }

    /// `None` unless every component is a plain directory and the leaf a regular readable file.
    pub fn pin_regular_file(root: &Path, relative: &Path) -> Option<PinnedFile> {
        try_pin_regular_file(root, relative).ok()
    }

    pub fn try_pin_regular_file(root: &Path, relative: &Path) -> std::io::Result<PinnedFile> {
        use std::io::ErrorKind::InvalidInput;

        let names: Vec<&OsStr> = relative
            .components()
            .map(|component| match component {
                std::path::Component::Normal(name) => Ok(name),
                _ => Err(InvalidInput),
            })
            .collect::<Result<_, _>>()?;
        let (leaf, folders) = names.split_last().ok_or(InvalidInput)?;
        let mut directory = Directory::open(root)?;
        let mut path = root.to_path_buf();
        for name in folders {
            if !directory.regular_or_directory(name)? {
                return Err(InvalidInput.into());
            }
            let child = directory.child(name)?;
            if !child.metadata()?.is_dir() {
                return Err(InvalidInput.into());
            }
            path.push(name);
            directory = Directory::from_child(child, path.clone());
        }
        if !directory.regular_or_directory(leaf)? {
            return Err(InvalidInput.into());
        }
        let file = directory.child(leaf)?;
        if !file.metadata()?.is_file() {
            return Err(InvalidInput.into());
        }
        Ok(PinnedFile {
            parent: directory,
            name: CString::new(leaf.as_bytes()).map_err(|_| InvalidInput)?,
            file,
            read_at: None,
        })
    }

    impl PinnedFile {
        pub fn copy_bounded(&mut self, max: u64, output: &mut impl Write) -> std::io::Result<u64> {
            use std::io::{self, Read, Seek};
            let before = self.stamp().ok_or(io::ErrorKind::InvalidData)?;
            if before.size > max {
                return Err(io::ErrorKind::FileTooLarge.into());
            }
            self.file.rewind()?;
            let bytes = io::copy(&mut (&mut self.file).take(max.saturating_add(1)), output)?;
            if bytes > max {
                return Err(io::ErrorKind::FileTooLarge.into());
            }
            if self.stamp() != Some(before) {
                return Err(io::ErrorKind::Interrupted.into());
            }
            Ok(bytes)
        }

        /// Classification, content, hash, size and times from the pinned descriptor only.
        pub fn read(&mut self, relative: &Path) -> Option<HandleRead> {
            self.read_using(relative, read_open_file)
        }

        fn read_using(
            &mut self,
            relative: &Path,
            reader: impl FnOnce(&mut File, &Path) -> Option<HandleRead>,
        ) -> Option<HandleRead> {
            self.read_at = None;
            let before = self.stamp()?;
            let read = reader(&mut self.file, relative)?;
            if self.stamp()? != before {
                return None;
            }
            self.read_at = Some(before);
            Some(read)
        }

        pub fn stamp(&self) -> Option<Stamp> {
            Some(stamp_of(&self.file.metadata().ok()?))
        }

        /// Device, inode, size and modification time (nanoseconds) of the pinned inode.
        pub fn identity(&self) -> Option<(u64, u64, u64, u128)> {
            let metadata = self.file.metadata().ok()?;
            let nanos = u128::try_from(metadata.mtime()).ok()? * 1_000_000_000
                + u128::try_from(metadata.mtime_nsec()).ok()?;
            Some((metadata.dev(), metadata.ino(), metadata.len(), nanos))
        }

        /// Replace the pinned file with `content`. `before_commit` runs after the replacement is
        /// written and flushed, immediately before the rename, so a caller can re-check scope.
        /// Fails with `conflict` when the pinned inode changed in place or was replaced.
        pub fn replace(
            &self,
            content: &str,
            before_commit: &dyn Fn() -> Result<(), ServiceError>,
        ) -> Result<(), ServiceError> {
            let read_at = self.read_at.ok_or_else(failed)?;
            let metadata = self.file.metadata().map_err(|_| failed())?;
            let parent = self.parent.as_file().as_raw_fd();
            let temp = CString::new(format!(".exec-save-{}.tmp", uuid::Uuid::new_v4()))
                .map_err(|_| failed())?;
            let descriptor = unsafe {
                libc::openat(
                    parent,
                    temp.as_ptr(),
                    libc::O_WRONLY
                        | libc::O_CREAT
                        | libc::O_EXCL
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC,
                    0o600 as libc::c_uint,
                )
            };
            if descriptor < 0 {
                return Err(failed());
            }
            let mut output = unsafe { File::from_raw_fd(descriptor) };
            let outcome = (|| -> Result<(), ServiceError> {
                output.write_all(content.as_bytes()).map_err(|_| failed())?;
                output
                    .set_permissions(metadata.permissions())
                    .map_err(|_| failed())?;
                output.sync_all().map_err(|_| failed())?;
                before_commit()?;
                // Last validation, with nothing between it and the rename.
                if self.stamp() != Some(read_at) || !self.leaf_is_pinned(&metadata) {
                    return Err(conflict());
                }
                let renamed =
                    unsafe { libc::renameat(parent, temp.as_ptr(), parent, self.name.as_ptr()) };
                if renamed != 0 {
                    return Err(failed());
                }
                Ok(())
            })();
            if outcome.is_err() {
                unsafe { libc::unlinkat(parent, temp.as_ptr(), 0) };
                return outcome;
            }
            // Make the new directory entry durable; the save is already visible.
            let _ = self.parent.as_file().sync_all();
            Ok(())
        }

        fn leaf_is_pinned(&self, pinned: &std::fs::Metadata) -> bool {
            let mut status: libc::stat = unsafe { std::mem::zeroed() };
            let found = unsafe {
                libc::fstatat(
                    self.parent.as_file().as_raw_fd(),
                    self.name.as_ptr(),
                    &mut status,
                    libc::AT_SYMLINK_NOFOLLOW,
                )
            };
            found == 0
                && (status.st_mode & libc::S_IFMT) == libc::S_IFREG
                && status.st_dev as u64 == pinned.dev()
                && status.st_ino as u64 == pinned.ino()
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_change_during_the_content_read_cannot_become_the_accepted_save_stamp() {
            let root = tempfile::tempdir().unwrap();
            let path = root.path().join("notes.txt");
            std::fs::write(&path, "old text").unwrap();
            let mut pinned = pin_regular_file(root.path(), Path::new("notes.txt")).unwrap();
            let read = pinned.read_using(Path::new("notes.txt"), |file, relative| {
                let before = read_open_file(file, relative);
                std::fs::write(&path, "new text is longer").unwrap();
                before
            });
            assert!(
                read.is_none(),
                "old content must not carry the new inode stamp"
            );
            assert!(pinned.replace("mine", &|| Ok(())).is_err());
            assert_eq!(std::fs::read_to_string(path).unwrap(), "new text is longer");
        }
    }
}
