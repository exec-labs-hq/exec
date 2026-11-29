//! Bounded sandbox tree copies anchored to no-follow directory descriptors.

use std::ffi::{CStr, CString, OsStr};
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path};

const MAX_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ENTRIES: usize = 32_768;
const MAX_DEPTH: usize = 32;
const DIRECTORY: i32 = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;

pub(super) struct Directory(File);

fn component(name: &OsStr) -> io::Result<CString> {
    CString::new(name.as_bytes()).map_err(|_| io::ErrorKind::InvalidInput.into())
}

impl Directory {
    pub(super) fn open(path: &Path, create: bool) -> io::Result<Self> {
        if !path.is_absolute() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut current = Self(File::open("/")?);
        for part in path.components() {
            match part {
                Component::RootDir => {}
                Component::Normal(name) => current = current.directory(name, create)?,
                _ => return Err(io::ErrorKind::InvalidInput.into()),
            }
        }
        Ok(current)
    }

    fn open_at(&self, name: &CStr, flags: i32, mode: libc::mode_t) -> io::Result<File> {
        // The descriptor stays live while the syscall resolves precisely this child entry.
        let fd = unsafe {
            libc::openat(
                self.0.as_raw_fd(),
                name.as_ptr(),
                flags,
                mode as libc::c_uint,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_fd(fd) })
    }

    fn directory(&self, name: &OsStr, create: bool) -> io::Result<Self> {
        let name = component(name)?;
        match self.open_at(&name, DIRECTORY, 0) {
            Ok(file) => Ok(Self(file)),
            Err(error) if create && error.kind() == io::ErrorKind::NotFound => {
                let result = unsafe { libc::mkdirat(self.0.as_raw_fd(), name.as_ptr(), 0o700) };
                if result < 0 {
                    let error = io::Error::last_os_error();
                    if error.kind() != io::ErrorKind::AlreadyExists {
                        return Err(error);
                    }
                }
                self.0.sync_all()?;
                self.open_at(&name, DIRECTORY, 0).map(Self)
            }
            Err(error) => Err(error),
        }
    }

    fn regular(&self, name: &CStr) -> io::Result<File> {
        let file = self.open_at(
            name,
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
            0,
        )?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || metadata.nlink() != 1 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(file)
    }

    pub(super) fn write_new(&self, name: &str, content: &[u8]) -> io::Result<bool> {
        let name = component(name.as_ref())?;
        let flags =
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC;
        match self.open_at(&name, flags, 0o600) {
            Ok(mut file) => {
                file.write_all(content)?;
                file.sync_all()?;
                self.sync()?;
                Ok(true)
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub(super) fn remove_file(&self, name: &str) -> io::Result<()> {
        let name = component(name.as_ref())?;
        if unsafe { libc::unlinkat(self.0.as_raw_fd(), name.as_ptr(), 0) } < 0 {
            return Err(io::Error::last_os_error());
        }
        self.sync()
    }

    pub(super) fn has_entry_prefix(&self, prefix: &str) -> io::Result<bool> {
        let mut entries = self.entries()?;
        for _ in 0..MAX_ENTRIES {
            let Some(name) = entries.next()? else {
                return Ok(false);
            };
            if name.to_bytes().starts_with(prefix.as_bytes()) {
                return Ok(true);
            }
        }
        Err(io::ErrorKind::InvalidData.into())
    }

    pub(super) fn sync(&self) -> io::Result<()> {
        self.0.sync_all()
    }

    pub(super) fn read_small(&self, name: &str, max: usize) -> io::Result<String> {
        let file = self.regular(&component(name.as_ref())?)?;
        let mut value = String::new();
        file.take(max as u64 + 1).read_to_string(&mut value)?;
        if value.len() > max {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(value)
    }

    pub(super) fn write_atomic(
        &self,
        name: &OsStr,
        mode: libc::mode_t,
        write: impl FnOnce(&mut File) -> io::Result<()>,
    ) -> io::Result<()> {
        let target = component(name)?;
        let temp = CString::new(format!(".exec-copy-{}", uuid::Uuid::new_v4())).unwrap();
        let mut file = self.open_at(
            &temp,
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            mode,
        )?;
        let fd = self.0.as_raw_fd();
        let result = (|| {
            write(&mut file)?;
            file.sync_all()?;
            if unsafe { libc::renameat(fd, temp.as_ptr(), fd, target.as_ptr()) } < 0 {
                return Err(io::Error::last_os_error());
            }
            self.0.sync_all()
        })();
        if result.is_err() {
            unsafe { libc::unlinkat(fd, temp.as_ptr(), 0) };
        }
        result
    }

    fn mode(&self, name: &CStr) -> io::Result<libc::mode_t> {
        let mut status = std::mem::MaybeUninit::<libc::stat>::uninit();
        if unsafe {
            libc::fstatat(
                self.0.as_raw_fd(),
                name.as_ptr(),
                status.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } < 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { status.assume_init().st_mode } & libc::S_IFMT)
    }

    fn entries(&self) -> io::Result<Entries> {
        let current = self.open_at(c".", DIRECTORY, 0)?;
        let fd = current.into_raw_fd();
        let stream = unsafe { libc::fdopendir(fd) };
        if stream.is_null() {
            let error = io::Error::last_os_error();
            unsafe { libc::close(fd) };
            return Err(error);
        }
        Ok(Entries(stream))
    }

    fn copy_link(&self, destination: &Self, name: &CStr) -> io::Result<()> {
        let mut target = [0; 4096];
        let length = unsafe {
            libc::readlinkat(
                self.0.as_raw_fd(),
                name.as_ptr(),
                target.as_mut_ptr(),
                target.len(),
            )
        };
        let length = usize::try_from(length).map_err(|_| io::Error::last_os_error())?;
        if length == target.len() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let bytes = unsafe { std::slice::from_raw_parts(target.as_ptr().cast::<u8>(), length) };
        let target = CString::new(bytes).map_err(|_| io::ErrorKind::InvalidData)?;
        if unsafe { libc::symlinkat(target.as_ptr(), destination.0.as_raw_fd(), name.as_ptr()) } < 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

struct Entries(*mut libc::DIR);

impl Entries {
    fn next(&mut self) -> io::Result<Option<&CStr>> {
        loop {
            #[cfg(target_os = "macos")]
            unsafe {
                *libc::__error() = 0
            };
            #[cfg(not(target_os = "macos"))]
            unsafe {
                *libc::__errno_location() = 0
            };
            let entry = unsafe { libc::readdir(self.0) };
            if entry.is_null() {
                let error = io::Error::last_os_error();
                return if error.raw_os_error() == Some(0) {
                    Ok(None)
                } else {
                    Err(error)
                };
            }
            let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
            if !matches!(name.to_bytes(), b"." | b"..") {
                return Ok(Some(name));
            }
        }
    }
}

impl Drop for Entries {
    fn drop(&mut self) {
        unsafe { libc::closedir(self.0) };
    }
}

mod copy;
pub(super) use copy::CopyBudget;
