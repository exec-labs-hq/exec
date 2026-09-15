use std::ffi::CString;
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::Path;

use super::super::paths::refuse;

pub(in crate::loops::report) struct Dir(OwnedFd);

fn component(name: &str) -> io::Result<CString> {
    CString::new(name).map_err(|_| refuse("a report path component contains a zero byte"))
}

fn last_error() -> io::Error {
    io::Error::last_os_error()
}

/// A component that exists but is a link, or is not a directory, is a
/// refusal rather than a system error: the caller turns it into something a
/// person can read, and the distinction matters for the tests.
fn classify(error: io::Error, link: &'static str, kind: &'static str) -> io::Error {
    match error.raw_os_error() {
        Some(libc::ELOOP) => refuse(link),
        Some(libc::ENOTDIR) => refuse(kind),
        _ => error,
    }
}

impl Dir {
    /// Open the root. The root is a directory Exec chose - a Run's own
    /// worktree, or a clone a person pointed at - so it is resolved by
    /// path. Everything below it is not.
    pub(in crate::loops::report) fn open(path: &Path) -> io::Result<Self> {
        use std::os::unix::ffi::OsStrExt;
        let raw = CString::new(path.as_os_str().as_bytes())
            .map_err(|_| refuse("the report root contains a zero byte"))?;
        let descriptor = unsafe {
            libc::open(
                raw.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
            )
        };
        if descriptor < 0 {
            return Err(classify(
                last_error(),
                "the report root is a link",
                "the report root is not a directory",
            ));
        }
        Ok(Self(unsafe { OwnedFd::from_raw_fd(descriptor) }))
    }

    pub(in crate::loops::report) fn child(&self, name: &str, create: bool) -> io::Result<Self> {
        let name = component(name)?;
        match self.open_child(&name) {
            Ok(directory) => Ok(directory),
            Err(error) if error.kind() == io::ErrorKind::NotFound && create => {
                if unsafe { libc::mkdirat(self.0.as_raw_fd(), name.as_ptr(), 0o700) } < 0 {
                    let error = last_error();
                    // Another attempt for the same Run got there first.
                    // Opening it below re-asks every question, so the race
                    // is settled by the open and not by trust.
                    if error.kind() != io::ErrorKind::AlreadyExists {
                        return Err(error);
                    }
                }
                self.open_child(&name)
            }
            Err(error) => Err(error),
        }
    }

    fn open_child(&self, name: &CString) -> io::Result<Self> {
        let descriptor = unsafe {
            libc::openat(
                self.0.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if descriptor < 0 {
            return Err(classify(
                last_error(),
                "a report path component is a link",
                "a report path component is not a directory",
            ));
        }
        Ok(Self(unsafe { OwnedFd::from_raw_fd(descriptor) }))
    }

    pub(in crate::loops::report) fn open_file(&self, name: &str) -> io::Result<File> {
        let name = component(name)?;
        let descriptor = unsafe {
            libc::openat(
                self.0.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if descriptor < 0 {
            return Err(classify(
                last_error(),
                "the report is a link",
                "the report is not a file",
            ));
        }
        Ok(unsafe { File::from_raw_fd(descriptor) })
    }

    /// Write the report so a reader sees either the previous content or the
    /// complete new content, never a prefix.
    ///
    /// `renameat` does not follow a link at the destination - it replaces
    /// the link itself - so the destination cannot redirect this write
    /// anywhere. The check below is therefore not a safety gate but a
    /// refusal to quietly clobber something that is not a report.
    pub(in crate::loops::report) fn write_atomic(
        &self,
        name: &str,
        contents: &[u8],
    ) -> io::Result<()> {
        use std::io::Write;
        let destination = component(name)?;
        let mut status = unsafe { std::mem::zeroed::<libc::stat>() };
        let known = unsafe {
            libc::fstatat(
                self.0.as_raw_fd(),
                destination.as_ptr(),
                &mut status,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } == 0;
        if known {
            match status.st_mode & libc::S_IFMT {
                libc::S_IFLNK => return Err(refuse("the report path is a link")),
                libc::S_IFDIR => return Err(refuse("the report path is a directory")),
                _ => {}
            }
        }
        let staging = component(&format!(".report-{}.tmp", uuid::Uuid::new_v4()))?;
        let descriptor = unsafe {
            libc::openat(
                self.0.as_raw_fd(),
                staging.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_CLOEXEC,
                0o600,
            )
        };
        if descriptor < 0 {
            return Err(last_error());
        }
        let mut file = unsafe { File::from_raw_fd(descriptor) };
        let result = (|| -> io::Result<()> {
            file.write_all(contents)?;
            file.sync_all()?;
            if unsafe {
                libc::renameat(
                    self.0.as_raw_fd(),
                    staging.as_ptr(),
                    self.0.as_raw_fd(),
                    destination.as_ptr(),
                )
            } < 0
            {
                return Err(last_error());
            }
            // Durable before success is reported: a rename that is still
            // only in the directory cache is a report that vanishes on
            // power loss.
            if unsafe { libc::fsync(self.0.as_raw_fd()) } < 0 {
                return Err(last_error());
            }
            Ok(())
        })();
        if result.is_err() {
            unsafe { libc::unlinkat(self.0.as_raw_fd(), staging.as_ptr(), 0) };
        }
        result
    }
}
