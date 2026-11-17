//! Unix descriptor operations for agent project configurations.

#[cfg(unix)]
mod imp {
    use std::ffi::{CString, OsStr};
    use std::fs::{File, Permissions};
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    pub(crate) struct Directory(OwnedFd);

    impl Drop for Directory {
        fn drop(&mut self) {
            let _ = unsafe { libc::flock(self.0.as_raw_fd(), libc::LOCK_UN) };
        }
    }

    pub(crate) struct Temporary {
        name: CString,
        pub(crate) file: File,
    }

    impl Directory {
        pub(crate) fn open_worktree(worktree: &Path) -> io::Result<Self> {
            Self::open_path(worktree)
        }
        pub(crate) fn open_cursor(worktree: &Path) -> io::Result<Self> {
            let root = Self::open_path(worktree)?;
            root.child(".cursor", true)
        }

        pub(crate) fn open_droid(worktree: &Path) -> io::Result<Self> {
            let root = Self::open_path(worktree)?;
            root.child(".factory", true)
        }

        pub(crate) fn try_lock(&self) -> io::Result<()> {
            // SAFETY: the owned descriptor stays open until the directory guard
            // is dropped, which releases this advisory lock.
            if unsafe { libc::flock(self.0.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
                Ok(())
            } else {
                Err(last_error())
            }
        }

        pub(crate) fn read_regular(
            &self,
            name: &str,
            max_bytes: u64,
        ) -> io::Result<Option<(Vec<u8>, Permissions)>> {
            let name = component(name)?;
            let descriptor = unsafe {
                libc::openat(
                    self.0.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
                )
            };
            if descriptor < 0 {
                let error = last_error();
                return if error.kind() == io::ErrorKind::NotFound {
                    Ok(None)
                } else {
                    Err(error)
                };
            }
            // SAFETY: `openat` returned a descriptor owned by this function.
            let file = unsafe { File::from_raw_fd(descriptor) };
            let metadata = file.metadata()?;
            if !metadata.is_file() {
                return Err(io::Error::other("configuration file is not regular"));
            }
            if metadata.len() > max_bytes {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "configuration file is too large",
                ));
            }
            let mut contents = Vec::with_capacity(metadata.len() as usize);
            use std::io::Read;
            let mut limited = Read::take(file, max_bytes.saturating_add(1));
            limited.read_to_end(&mut contents)?;
            if contents.len() > max_bytes as usize {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "configuration file is too large",
                ));
            }
            Ok(Some((contents, metadata.permissions())))
        }

        pub(crate) fn create_temporary(&self, name: &str) -> io::Result<Temporary> {
            let name = component(name)?;
            let descriptor = unsafe {
                libc::openat(
                    self.0.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_WRONLY
                        | libc::O_CREAT
                        | libc::O_EXCL
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC,
                    0o600,
                )
            };
            if descriptor < 0 {
                return Err(last_error());
            }
            // SAFETY: `openat` returned a descriptor owned by this function.
            Ok(Temporary {
                name,
                file: unsafe { File::from_raw_fd(descriptor) },
            })
        }

        pub(crate) fn replace(&self, temporary: &Temporary, destination: &str) -> io::Result<()> {
            let destination = component(destination)?;
            // `renameat` changes directory entries relative to this pinned
            // configuration descriptor. It never resolves a swapped parent path.
            if unsafe {
                libc::renameat(
                    self.0.as_raw_fd(),
                    temporary.name.as_ptr(),
                    self.0.as_raw_fd(),
                    destination.as_ptr(),
                )
            } == 0
            {
                Ok(())
            } else {
                Err(last_error())
            }
        }

        pub(crate) fn remove(&self, temporary: &Temporary) {
            // SAFETY: both the parent descriptor and generated temporary name
            // belong to this module. Cleanup is deliberately best effort.
            unsafe {
                libc::unlinkat(self.0.as_raw_fd(), temporary.name.as_ptr(), 0);
            }
        }

        pub(crate) fn sync(&self) {
            // SAFETY: the directory descriptor is valid for the guard lifetime.
            unsafe {
                libc::fsync(self.0.as_raw_fd());
            }
        }

        fn open_path(path: &Path) -> io::Result<Self> {
            let path = component(path.as_os_str())?;
            let descriptor = unsafe {
                libc::open(
                    path.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if descriptor < 0 {
                return Err(last_error());
            }
            // SAFETY: `open` returned a descriptor owned by this function.
            Ok(Self(unsafe { OwnedFd::from_raw_fd(descriptor) }))
        }

        pub(crate) fn child(&self, name: &str, create: bool) -> io::Result<Self> {
            let name = component(name)?;
            let descriptor = unsafe {
                libc::openat(
                    self.0.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if descriptor >= 0 {
                // SAFETY: `openat` returned a descriptor owned by this function.
                return Ok(Self(unsafe { OwnedFd::from_raw_fd(descriptor) }));
            }
            let error = last_error();
            if error.kind() != io::ErrorKind::NotFound || !create {
                return Err(error);
            }
            if unsafe { libc::mkdirat(self.0.as_raw_fd(), name.as_ptr(), 0o700) } < 0 {
                let error = last_error();
                if error.kind() != io::ErrorKind::AlreadyExists {
                    return Err(error);
                }
            }
            self.child(
                name.to_str()
                    .map_err(|_| io::Error::other("invalid path"))?,
                false,
            )
        }
    }

    fn component(value: impl AsRef<OsStr>) -> io::Result<CString> {
        CString::new(value.as_ref().as_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "path contains a zero byte"))
    }

    fn last_error() -> io::Error {
        io::Error::last_os_error()
    }
}

#[cfg(not(unix))]
mod imp {
    use std::fs::{File, Permissions};
    use std::io;
    use std::path::Path;

    pub(crate) struct Directory;
    pub(crate) struct Temporary {
        pub(crate) file: File,
    }

    impl Directory {
        pub(crate) fn open_worktree(_worktree: &Path) -> io::Result<Self> {
            Err(io::Error::other("unavailable"))
        }
        pub(crate) fn open_cursor(_worktree: &Path) -> io::Result<Self> {
            Err(io::Error::other(
                "descriptor-safe configuration is unavailable",
            ))
        }
        pub(crate) fn open_droid(worktree: &Path) -> io::Result<Self> {
            Self::open_cursor(worktree)
        }
        pub(crate) fn child(&self, _name: &str, _create: bool) -> io::Result<Self> {
            Err(io::Error::other("unavailable"))
        }
        pub(crate) fn try_lock(&self) -> io::Result<()> {
            Err(io::Error::other("unavailable"))
        }
        pub(crate) fn read_regular(
            &self,
            _name: &str,
            _max_bytes: u64,
        ) -> io::Result<Option<(Vec<u8>, Permissions)>> {
            Err(io::Error::other("unavailable"))
        }
        pub(crate) fn create_temporary(&self, _name: &str) -> io::Result<Temporary> {
            Err(io::Error::other("unavailable"))
        }
        pub(crate) fn replace(&self, _temporary: &Temporary, _destination: &str) -> io::Result<()> {
            Err(io::Error::other("unavailable"))
        }
        pub(crate) fn remove(&self, _temporary: &Temporary) {}
        pub(crate) fn sync(&self) {}
    }
}

pub(super) use imp::Directory;
