//! Directory-handle operations. Every user filename is one checked component.
use super::{NoteError, Result};
use std::{
    ffi::{CStr, CString},
    fs::File,
    io::{Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::MetadataExt,
    },
    path::{Component, Path, PathBuf},
    sync::Arc,
};
#[derive(Clone, Debug)]
pub(crate) struct Dir {
    pub file: Arc<File>,
    pub path: PathBuf,
    pub private: bool,
}
fn c_name(name: &str) -> Result<CString> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return Err(NoteError::Invalid("unsafe file component".into()));
    }
    CString::new(name).map_err(|_| NoteError::Invalid("unsafe file component".into()))
}
fn owned(fd: i32) -> Result<File> {
    if fd < 0 {
        Err(std::io::Error::last_os_error().into())
    } else {
        Ok(unsafe { File::from_raw_fd(fd) })
    }
}
fn chmod(file: &File, mode: u32) -> Result<()> {
    if unsafe { libc::fchmod(file.as_raw_fd(), mode as libc::mode_t) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}
impl Dir {
    pub fn open(path: &Path, create: bool, private: bool) -> Result<Self> {
        if !path.is_absolute() {
            return Err(NoteError::Invalid("absolute directory required".into()));
        }
        // Standard macOS aliases are trusted OS layout, not lane-provided links.
        let resolved = if cfg!(target_os = "macos") && path.starts_with("/var") {
            Path::new("/private/var").join(path.strip_prefix("/var").unwrap())
        } else if cfg!(target_os = "macos") && path.starts_with("/tmp") {
            Path::new("/private/tmp").join(path.strip_prefix("/tmp").unwrap())
        } else {
            path.to_path_buf()
        };
        let root = CString::new("/").unwrap();
        let file = owned(unsafe {
            libc::open(
                root.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
            )
        })?;
        let mut current = Self {
            file: Arc::new(file),
            path: PathBuf::from("/"),
            private: false,
        };
        for component in resolved.components() {
            match component {
                Component::RootDir => {}
                Component::Normal(name) => {
                    current = current.child_mode(
                        name.to_str()
                            .ok_or_else(|| NoteError::Invalid("non-UTF8 directory".into()))?,
                        create,
                        false,
                        if private { 0o700 } else { 0o755 },
                    )?
                }
                _ => return Err(NoteError::Invalid("unsafe directory path".into())),
            }
        }
        current.private = private;
        if private {
            current.require_owner()?;
            chmod(&current.file, 0o700)?;
        }
        Ok(current)
    }
    pub fn child(&self, name: &str, create: bool, private: bool) -> Result<Self> {
        self.child_mode(name, create, private, if private { 0o700 } else { 0o755 })
    }
    fn child_mode(
        &self,
        name: &str,
        create: bool,
        private: bool,
        mode: libc::mode_t,
    ) -> Result<Self> {
        let c = c_name(name)?;
        if create {
            let result = unsafe { libc::mkdirat(self.file.as_raw_fd(), c.as_ptr(), mode) };
            if result != 0
                && std::io::Error::last_os_error().kind() != std::io::ErrorKind::AlreadyExists
            {
                return Err(std::io::Error::last_os_error().into());
            }
        }
        let file = owned(unsafe {
            libc::openat(
                self.file.as_raw_fd(),
                c.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        })?;
        let dir = Self {
            file: Arc::new(file),
            path: self.path.join(name),
            private,
        };
        if private {
            dir.require_owner()?;
            chmod(&dir.file, 0o700)?;
        }
        Ok(dir)
    }
    fn require_owner(&self) -> Result<()> {
        if self.file.metadata()?.uid() != unsafe { libc::geteuid() } {
            return Err(NoteError::Invalid(
                "private directory owner mismatch".into(),
            ));
        }
        Ok(())
    }
    pub fn identity(&self) -> Result<(u64, u64)> {
        let m = self.file.metadata()?;
        Ok((m.dev(), m.ino()))
    }
    pub fn revalidate(&self) -> Result<()> {
        let reopened = Self::open(&self.path, false, self.private)?;
        if self.identity()? != reopened.identity()? {
            return Err(super::conflict("changed_root"));
        }
        Ok(())
    }
    pub fn read(&self, name: &str, limit: usize) -> Result<Vec<u8>> {
        let c = c_name(name)?;
        let mut file = owned(unsafe {
            libc::openat(
                self.file.as_raw_fd(),
                c.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            )
        })?;
        let m = file.metadata()?;
        if !m.is_file() || m.nlink() != 1 {
            return Err(NoteError::Invalid(
                "note must be an single-link regular file".into(),
            ));
        }
        if m.len() > limit as u64 {
            return Err(NoteError::Limit);
        }
        if self.private {
            if m.uid() != unsafe { libc::geteuid() } {
                return Err(NoteError::Invalid("private file owner mismatch".into()));
            }
            // Reads must not rewrite already-correct metadata for every catalog entry.
            if m.mode() & 0o7777 != 0o600 {
                chmod(&file, 0o600)?;
            }
        }
        let mut bytes = vec![];
        Read::by_ref(&mut file)
            .take(limit as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() > limit {
            return Err(NoteError::Limit);
        }
        Ok(bytes)
    }
    pub fn create(&self, name: &str, bytes: &[u8], mode: u32) -> Result<()> {
        let c = c_name(name)?;
        let mut file = owned(unsafe {
            libc::openat(
                self.file.as_raw_fd(),
                c.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                mode as libc::c_uint,
            )
        })?;
        chmod(&file, mode)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        self.sync()
    }
    pub fn names(&self) -> Result<Vec<String>> {
        let dot = CString::new(".").unwrap();
        let duplicate = unsafe {
            libc::openat(
                self.file.as_raw_fd(),
                dot.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
            )
        };
        if duplicate < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let dir = unsafe { libc::fdopendir(duplicate) };
        if dir.is_null() {
            unsafe {
                libc::close(duplicate);
            }
            return Err(std::io::Error::last_os_error().into());
        }
        let mut names = vec![];
        loop {
            let entry = unsafe { libc::readdir(dir) };
            if entry.is_null() {
                break;
            }
            let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }
                .to_string_lossy()
                .into_owned();
            if name != "." && name != ".." {
                names.push(name);
                if names.len() > 100_000 {
                    unsafe {
                        libc::closedir(dir);
                    }
                    return Err(NoteError::Limit);
                }
            }
        }
        unsafe {
            libc::closedir(dir);
        }
        names.sort();
        Ok(names)
    }
    pub fn unlink(&self, name: &str) -> Result<()> {
        let c = c_name(name)?;
        if unsafe { libc::unlinkat(self.file.as_raw_fd(), c.as_ptr(), 0) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        self.sync()
    }
    pub fn sync(&self) -> Result<()> {
        self.file.sync_all()?;
        Ok(())
    }
    pub fn mode(&self, name: &str) -> Result<u32> {
        let c = c_name(name)?;
        let file = owned(unsafe {
            libc::openat(
                self.file.as_raw_fd(),
                c.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            )
        })?;
        let m = file.metadata()?;
        if !m.is_file() || m.nlink() != 1 {
            return Err(NoteError::Invalid("unsafe file type".into()));
        }
        Ok(m.mode() & 0o777)
    }
    pub fn protect(&self, name: &str) -> Result<()> {
        let c = c_name(name)?;
        let file = owned(unsafe {
            libc::openat(
                self.file.as_raw_fd(),
                c.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            )
        })?;
        let metadata = file.metadata()?;
        if !metadata.is_file()
            || metadata.nlink() != 1
            || metadata.uid() != unsafe { libc::geteuid() }
        {
            return Err(NoteError::Invalid("unsafe capture file".into()));
        }
        chmod(&file, 0o600)
    }
    pub fn regular_exists(&self, name: &str) -> Result<bool> {
        match self.read(name, super::format::MAX_NOTE_BYTES) {
            Ok(_) => Ok(true),
            Err(NoteError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e),
        }
    }
}
pub(crate) fn component(name: &str) -> Result<CString> {
    c_name(name)
}
