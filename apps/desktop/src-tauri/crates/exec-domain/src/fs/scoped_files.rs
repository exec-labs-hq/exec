//! Filesystem effects anchored to a trusted directory descriptor.

use std::fs::File;
use std::io::{self, Write};
use std::path::Path;

#[cfg(unix)]
pub use unix::{
    scoped_directory_names, scoped_open_directory, scoped_remove_file, scoped_rename_directory,
    scoped_write_with,
};

#[cfg(not(unix))]
pub fn scoped_directory_names(
    _root: &Path,
    _relative: &Path,
) -> io::Result<Box<dyn Iterator<Item = io::Result<std::ffi::OsString>>>> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(not(unix))]
pub fn scoped_open_directory(_root: &Path, _relative: &Path, _create: bool) -> io::Result<File> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(not(unix))]
pub fn scoped_rename_directory(_root: &Path, _source: &Path, _target: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(not(unix))]
pub fn scoped_remove_file(_root: &Path, _relative: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(not(unix))]
pub fn scoped_write_with(
    _root: &Path,
    _relative: &Path,
    _write: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

pub fn scoped_write(root: &Path, relative: &Path, content: &[u8]) -> io::Result<()> {
    scoped_write_with(root, relative, |file| file.write_all(content))
}

#[cfg(unix)]
mod unix {
    use std::ffi::{CString, OsStr, OsString};
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Component;

    use super::*;
    use crate::fs::library::directory::Directory;

    pub fn scoped_directory_names(
        root: &Path,
        relative: &Path,
    ) -> io::Result<Box<dyn Iterator<Item = io::Result<OsString>>>> {
        open_parent(root, relative, false)?.entries()
    }

    pub fn scoped_open_directory(root: &Path, relative: &Path, create: bool) -> io::Result<File> {
        open_parent(root, relative, create)?.as_file().try_clone()
    }

    pub fn scoped_rename_directory(root: &Path, source: &Path, target: &Path) -> io::Result<()> {
        let parent = source.parent().ok_or(io::ErrorKind::InvalidInput)?;
        if target.parent() != Some(parent) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let source = source.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        let target = target.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        let directory = open_parent(root, parent, false)?;
        if !directory.child(source)?.metadata()?.is_dir() {
            return Err(io::ErrorKind::NotADirectory.into());
        }
        let fd = directory.as_file().as_raw_fd();
        let source = component(source)?;
        let target = component(target)?;
        if unsafe { libc::renameat(fd, source.as_ptr(), fd, target.as_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        directory.as_file().sync_all()
    }

    pub fn scoped_remove_file(root: &Path, relative: &Path) -> io::Result<()> {
        let (directory, name) = parent_and_name(root, relative, false)?;
        if unsafe { libc::unlinkat(directory.as_file().as_raw_fd(), name.as_ptr(), 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
        directory.as_file().sync_all()
    }

    pub fn scoped_write_with(
        root: &Path,
        relative: &Path,
        write: impl FnOnce(&mut File) -> io::Result<()>,
    ) -> io::Result<()> {
        let (directory, name) = parent_and_name(root, relative, true)?;
        let fd = directory.as_file().as_raw_fd();
        let temp = component(OsStr::new(&format!(".exec-{}.tmp", uuid::Uuid::new_v4())))?;
        let raw = unsafe {
            libc::openat(
                fd,
                temp.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600 as libc::c_uint,
            )
        };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        let mut file = unsafe { File::from_raw_fd(raw) };
        let result = (|| {
            write(&mut file)?;
            file.sync_all()?;
            if unsafe { libc::renameat(fd, temp.as_ptr(), fd, name.as_ptr()) } != 0 {
                return Err(io::Error::last_os_error());
            }
            directory.as_file().sync_all()
        })();
        if result.is_err() {
            unsafe { libc::unlinkat(fd, temp.as_ptr(), 0) };
        }
        result
    }

    fn parent_and_name(
        root: &Path,
        relative: &Path,
        create: bool,
    ) -> io::Result<(Directory, CString)> {
        let name = relative.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        let parents = relative.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let directory = open_parent(root, parents, create)?;
        match directory.regular_or_directory(name) {
            Ok(true) if directory.child(name)?.metadata()?.is_file() => {}
            Err(error) if create && error.kind() == io::ErrorKind::NotFound => {}
            Ok(_) => return Err(io::ErrorKind::PermissionDenied.into()),
            Err(error) => return Err(error),
        }
        Ok((directory, component(name)?))
    }

    fn open_parent(root: &Path, relative: &Path, create: bool) -> io::Result<Directory> {
        let mut dir = Directory::open(root)?;
        for part in relative.components() {
            let Component::Normal(name) = part else {
                return Err(io::ErrorKind::InvalidInput.into());
            };
            if create {
                let name = component(name)?;
                if unsafe { libc::mkdirat(dir.as_file().as_raw_fd(), name.as_ptr(), 0o700) } != 0 {
                    let error = io::Error::last_os_error();
                    if error.kind() != io::ErrorKind::AlreadyExists {
                        return Err(error);
                    }
                }
            }
            let child = dir.child(name)?;
            if !child.metadata()?.is_dir() {
                return Err(io::ErrorKind::NotADirectory.into());
            }
            dir = Directory::from_child(child, Path::new("").to_owned());
        }
        Ok(dir)
    }

    fn component(name: &OsStr) -> io::Result<CString> {
        CString::new(name.as_bytes()).map_err(|_| io::ErrorKind::InvalidInput.into())
    }
}
