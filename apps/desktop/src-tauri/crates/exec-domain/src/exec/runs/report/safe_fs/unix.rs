use std::ffi::{CStr, CString};
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::Path;

use super::super::paths::refuse;

pub(in crate::exec::runs) struct Dir(OwnedFd);

fn component(name: &str) -> io::Result<CString> {
    CString::new(name).map_err(|_| refuse("a report path component contains a zero byte"))
}

fn last_error() -> io::Error {
    io::Error::last_os_error()
}

fn classify(error: io::Error, link: &'static str, kind: &'static str) -> io::Error {
    match error.raw_os_error() {
        Some(libc::ELOOP) => refuse(link),
        Some(libc::ENOTDIR) => refuse(kind),
        _ => error,
    }
}

fn refuse_existing_file(name: &CString, directory: &OwnedFd) -> io::Result<()> {
    let mut status = unsafe { std::mem::zeroed::<libc::stat>() };
    if unsafe {
        libc::fstatat(
            directory.as_raw_fd(),
            name.as_ptr(),
            &mut status,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } < 0
    {
        return Err(last_error());
    }
    match status.st_mode & libc::S_IFMT {
        libc::S_IFLNK => Err(refuse("the report path is a link")),
        libc::S_IFREG => Ok(()),
        libc::S_IFDIR => Err(refuse("the report path is a directory")),
        _ => Err(refuse("the report is not a regular file")),
    }
}

impl Dir {
    pub(in crate::exec::runs) fn open(path: &Path) -> io::Result<Self> {
        use std::os::unix::ffi::OsStrExt;

        let raw = CString::new(path.as_os_str().as_bytes())
            .map_err(|_| refuse("the report root contains a zero byte"))?;
        let descriptor = unsafe {
            libc::open(
                raw.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | libc::O_NOFOLLOW,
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

    pub(in crate::exec::runs) fn child(&self, name: &str, create: bool) -> io::Result<Self> {
        let name = component(name)?;
        match self.open_child(&name) {
            Ok(directory) => Ok(directory),
            Err(error) if error.kind() == io::ErrorKind::NotFound && create => {
                if unsafe { libc::mkdirat(self.0.as_raw_fd(), name.as_ptr(), 0o700) } < 0 {
                    let error = last_error();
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

    pub(in crate::exec::runs) fn open_file(&self, name: &str) -> io::Result<File> {
        let name = component(name)?;
        refuse_existing_file(&name, &self.0)?;
        let descriptor = unsafe {
            libc::openat(
                self.0.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if descriptor < 0 {
            return Err(classify(
                last_error(),
                "the report is a link",
                "the report is not a regular file",
            ));
        }
        let file = unsafe { File::from_raw_fd(descriptor) };
        if !file.metadata()?.is_file() {
            return Err(refuse("the report is not a regular file"));
        }
        Ok(file)
    }

    /// Atomically create the report. If another writer created the destination
    /// first, its contents must match exactly or this call refuses to overwrite.
    pub(in crate::exec::runs) fn write_create_or_identical(
        &self,
        name: &str,
        contents: &[u8],
    ) -> io::Result<()> {
        use std::io::Write;

        let destination = component(name)?;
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
        let mut staging_file = unsafe { File::from_raw_fd(descriptor) };
        let result = (|| -> io::Result<()> {
            staging_file.write_all(contents)?;
            staging_file.sync_all()?;
            if unsafe {
                libc::linkat(
                    self.0.as_raw_fd(),
                    staging.as_ptr(),
                    self.0.as_raw_fd(),
                    destination.as_ptr(),
                    0,
                )
            } == 0
            {
                if unsafe { libc::fsync(self.0.as_raw_fd()) } < 0 {
                    return Err(last_error());
                }
                return Ok(());
            }
            let error = last_error();
            if error.kind() != io::ErrorKind::AlreadyExists {
                return Err(error);
            }
            let existing = self.open_file(name)?;
            if existing.metadata()?.len() != contents.len() as u64 {
                return Err(refuse("a different report already exists"));
            }
            use std::io::Read;
            let mut existing_bytes = Vec::with_capacity(contents.len());
            existing
                .take(contents.len() as u64 + 1)
                .read_to_end(&mut existing_bytes)?;
            if existing_bytes != contents {
                return Err(refuse("a different report already exists"));
            }
            Ok(())
        })();
        unsafe { libc::unlinkat(self.0.as_raw_fd(), staging.as_ptr(), 0) };
        if result.is_ok() && unsafe { libc::fsync(self.0.as_raw_fd()) } < 0 {
            return Err(last_error());
        }
        result
    }

    pub(in crate::exec::runs) fn entries(&self) -> io::Result<Vec<String>> {
        let descriptor = unsafe { libc::dup(self.0.as_raw_fd()) };
        if descriptor < 0 {
            return Err(last_error());
        }
        let stream = unsafe { libc::fdopendir(descriptor) };
        if stream.is_null() {
            unsafe { libc::close(descriptor) };
            return Err(last_error());
        }

        clear_errno();
        let result = (|| {
            let mut entries = Vec::new();
            loop {
                let entry = unsafe { libc::readdir(stream) };
                if entry.is_null() {
                    let error = last_error();
                    if error.raw_os_error() == Some(0) {
                        break;
                    }
                    return Err(error);
                }
                let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }
                    .to_str()
                    .map_err(|_| refuse("a report directory entry is not valid text"))?;
                if name != "." && name != ".." {
                    entries.push(name.to_owned());
                }
            }
            Ok(entries)
        })();
        let close_result = if unsafe { libc::closedir(stream) } == 0 {
            Ok(())
        } else {
            Err(last_error())
        };
        result.and_then(|entries| close_result.map(|()| entries))
    }
}

#[cfg(target_os = "macos")]
fn clear_errno() {
    unsafe { *libc::__error() = 0 };
}

#[cfg(not(target_os = "macos"))]
fn clear_errno() {
    unsafe { *libc::__errno_location() = 0 };
}
