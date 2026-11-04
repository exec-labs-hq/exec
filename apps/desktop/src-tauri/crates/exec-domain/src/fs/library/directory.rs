//! Descriptor-relative discovery never follows a directory or file symlink.
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};

pub(in crate::fs) struct Directory {
    #[cfg(unix)]
    handle: File,
    #[cfg(not(unix))]
    path: PathBuf,
}

#[cfg(unix)]
fn component(name: &OsStr) -> io::Result<std::ffi::CString> {
    use std::os::unix::ffi::OsStrExt;
    std::ffi::CString::new(name.as_bytes()).map_err(|_| io::ErrorKind::InvalidInput.into())
}

impl Directory {
    pub(in crate::fs) fn open(path: &Path) -> io::Result<Self> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            let handle = std::fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
                .open(path)?;
            Ok(Self { handle })
        }
        #[cfg(not(unix))]
        {
            let metadata = path.symlink_metadata()?;
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            Ok(Self {
                path: path.to_owned(),
            })
        }
    }

    pub(in crate::fs) fn entries(
        &self,
    ) -> io::Result<Box<dyn Iterator<Item = io::Result<OsString>>>> {
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            let duplicate =
                unsafe { libc::fcntl(self.handle.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 0) };
            if duplicate < 0 {
                return Err(io::Error::last_os_error());
            }
            // fdopendir owns this duplicate, while the original anchors openat calls.
            let stream = unsafe { libc::fdopendir(duplicate) };
            if stream.is_null() {
                let error = io::Error::last_os_error();
                unsafe {
                    libc::close(duplicate);
                }
                return Err(error);
            }
            Ok(Box::new(Entries {
                stream,
                finished: false,
            }))
        }
        #[cfg(not(unix))]
        Ok(Box::new(
            std::fs::read_dir(&self.path)?.map(|entry| entry.map(|entry| entry.file_name())),
        ))
    }

    pub(in crate::fs) fn regular_or_directory(&self, name: &OsStr) -> io::Result<bool> {
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            let name = component(name)?;
            let mut status = unsafe { std::mem::zeroed::<libc::stat>() };
            if unsafe {
                libc::fstatat(
                    self.handle.as_raw_fd(),
                    name.as_ptr(),
                    &mut status,
                    libc::AT_SYMLINK_NOFOLLOW,
                )
            } < 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(matches!(
                status.st_mode & libc::S_IFMT,
                libc::S_IFREG | libc::S_IFDIR
            ))
        }
        #[cfg(not(unix))]
        {
            let metadata = self.path.join(name).symlink_metadata()?;
            Ok(!metadata.file_type().is_symlink() && (metadata.is_file() || metadata.is_dir()))
        }
    }

    pub(in crate::fs) fn child(&self, name: &OsStr) -> io::Result<File> {
        #[cfg(unix)]
        {
            use std::os::fd::{AsRawFd, FromRawFd};
            let name = component(name)?;
            // NONBLOCK prevents a racing FIFO from blocking the catalog worker.
            let descriptor = unsafe {
                libc::openat(
                    self.handle.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
                )
            };
            if descriptor < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(unsafe { File::from_raw_fd(descriptor) })
        }
        #[cfg(not(unix))]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // Open the entry itself, including directory handles, rather than its target.
            std::fs::OpenOptions::new()
                .read(true)
                .custom_flags(0x02000000 | 0x00200000)
                .open(self.path.join(name))
        }
    }

    /// The directory descriptor itself, so a caller can anchor `openat`/`renameat` to it.
    #[cfg(unix)]
    pub(in crate::fs) fn as_file(&self) -> &File {
        &self.handle
    }

    pub(in crate::fs) fn from_child(handle: File, _path: PathBuf) -> Self {
        Self {
            #[cfg(unix)]
            handle,
            #[cfg(not(unix))]
            path: {
                drop(handle);
                _path
            },
        }
    }
}

#[cfg(unix)]
struct Entries {
    stream: *mut libc::DIR,
    finished: bool,
}

#[cfg(unix)]
impl Iterator for Entries {
    type Item = io::Result<OsString>;
    fn next(&mut self) -> Option<Self::Item> {
        use std::ffi::CStr;
        use std::os::unix::ffi::OsStringExt;
        if self.finished {
            return None;
        }
        loop {
            #[cfg(any(target_os = "macos", target_os = "ios", target_os = "freebsd"))]
            unsafe {
                *libc::__error() = 0;
            }
            #[cfg(any(target_os = "linux", target_os = "android"))]
            unsafe {
                *libc::__errno_location() = 0;
            }
            let entry = unsafe { libc::readdir(self.stream) };
            if entry.is_null() {
                self.finished = true;
                let error = io::Error::last_os_error();
                return (error.raw_os_error().unwrap_or(0) != 0).then_some(Err(error));
            }
            // readdir's name lives until the next call, so copy it before returning.
            let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
            if name != b"." && name != b".." {
                return Some(Ok(OsString::from_vec(name.to_vec())));
            }
        }
    }
}

#[cfg(unix)]
impl Drop for Entries {
    fn drop(&mut self) {
        unsafe {
            libc::closedir(self.stream);
        }
    }
}
