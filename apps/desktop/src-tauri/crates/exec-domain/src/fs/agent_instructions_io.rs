//! Descriptor-anchored file reads and atomic commits inside a `PinnedFolder`.
use std::io::Read;

use crate::reliability::ServiceError;

use super::agent_instructions::MAX_INSTRUCTIONS_BYTES;
use super::agent_instructions_scope::PinnedFolder;
use super::fs_error;
use super::handle::sha256_hex;
use super::inspection::SNIFF;

const EDITABLE_LIMIT: usize = MAX_INSTRUCTIONS_BYTES * 2;
type Commit<'a> = &'a dyn Fn() -> Result<(), ServiceError>;

#[cfg(unix)]
pub(super) use unix::{delete_leaf, ensure_absent, read_leaf, write_leaf};

#[cfg(not(unix))]
pub(super) use fallback::{delete_leaf, ensure_absent, read_leaf, write_leaf};

fn refuse(code: &str, msg: String) -> ServiceError {
    ServiceError::new(code, msg, false)
}
pub(super) fn not_plain_text(name: &str) -> ServiceError {
    refuse("invalid_instructions", format!("{name} is not plain text."))
}
pub(super) fn conflict(name: &str) -> ServiceError {
    refuse(
        "conflict",
        format!("{name} changed on disk. Reload before saving."),
    )
}
pub(super) fn read_err(name: &str) -> ServiceError {
    fs_error(format!("{name} could not be read."))
}
fn save_err(name: &str) -> ServiceError {
    fs_error(format!("{name} could not be saved."))
}

fn decode_editable(file: &std::fs::File, len: u64, name: &str) -> Result<String, ServiceError> {
    let too_big = || {
        refuse(
            "file_too_large",
            format!("{name} is too large to edit here."),
        )
    };
    if len > EDITABLE_LIMIT as u64 {
        return Err(too_big());
    }
    let mut bytes = Vec::with_capacity(len as usize);
    file.take(EDITABLE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| read_err(name))?;
    if bytes.len() > EDITABLE_LIMIT {
        return Err(too_big());
    }
    if bytes[..bytes.len().min(SNIFF)].contains(&0) {
        return Err(not_plain_text(name));
    }
    String::from_utf8(bytes).map_err(|_| not_plain_text(name))
}

#[cfg(unix)]
mod unix {
    use std::ffi::CString;
    use std::fs::File;
    use std::io::{self, Write};
    use std::os::fd::{FromRawFd, RawFd};
    use std::os::unix::fs::MetadataExt;

    use super::*;

    type Stamp = (u64, u64, u64, i64, i64, i64, i64);

    fn stamp_of(m: &std::fs::Metadata) -> Stamp {
        (
            m.dev(),
            m.ino(),
            m.len(),
            m.mtime(),
            m.mtime_nsec(),
            m.ctime(),
            m.ctime_nsec(),
        )
    }

    pub struct PinnedRead {
        pub text: String,
        pub sha256: String,
        permissions: std::fs::Permissions,
        file: File,
        stamp: Stamp,
    }

    fn c_leaf(name: &str) -> Result<CString, ServiceError> {
        CString::new(name.as_bytes()).map_err(|_| fs_error(format!("{name} is invalid.")))
    }

    fn fstat_leaf(fd: RawFd, leaf: &CString) -> io::Result<libc::stat> {
        let mut st = unsafe { std::mem::zeroed::<libc::stat>() };
        if unsafe { libc::fstatat(fd, leaf.as_ptr(), &mut st, libc::AT_SYMLINK_NOFOLLOW) } == 0 {
            Ok(st)
        } else {
            Err(io::Error::last_os_error())
        }
    }

    impl PinnedRead {
        #[allow(clippy::unnecessary_cast)]
        fn matches_on_disk(&self, fd: RawFd, leaf: &CString) -> bool {
            let (Ok(now), Ok(st)) = (self.file.metadata(), fstat_leaf(fd, leaf)) else {
                return false;
            };
            stamp_of(&now) == self.stamp
                && (st.st_mode & libc::S_IFMT) == libc::S_IFREG
                && (st.st_dev as u64, st.st_ino as u64, st.st_size as u64)
                    == (self.stamp.0, self.stamp.1, self.stamp.2)
        }
    }

    pub fn read_leaf(
        folder: &PinnedFolder,
        name: &str,
    ) -> Result<Option<PinnedRead>, ServiceError> {
        let Some((file, meta)) = folder.open_regular(name)? else {
            return Ok(None);
        };
        let stamp = stamp_of(&meta);
        let text = decode_editable(&file, meta.len(), name)?;
        if stamp_of(&file.metadata().map_err(|_| read_err(name))?) != stamp {
            return Err(conflict(name));
        }
        let sha256 = sha256_hex(text.as_bytes());
        Ok(Some(PinnedRead {
            text,
            sha256,
            permissions: meta.permissions(),
            file,
            stamp,
        }))
    }

    fn publish(
        fd: RawFd,
        tmp: &CString,
        leaf: &CString,
        prev: Option<&PinnedRead>,
        name: &str,
    ) -> Result<(), ServiceError> {
        if let Some(prev) = prev {
            if !prev.matches_on_disk(fd, leaf) {
                return Err(conflict(name));
            }
            return (unsafe { libc::renameat(fd, tmp.as_ptr(), fd, leaf.as_ptr()) } == 0)
                .then_some(())
                .ok_or_else(|| save_err(name));
        }
        if unsafe { libc::linkat(fd, tmp.as_ptr(), fd, leaf.as_ptr(), 0) } != 0 {
            let exists = io::Error::last_os_error().kind() == io::ErrorKind::AlreadyExists;
            return Err(if exists {
                conflict(name)
            } else {
                save_err(name)
            });
        }
        unsafe { libc::unlinkat(fd, tmp.as_ptr(), 0) };
        Ok(())
    }

    pub fn write_leaf(
        folder: &PinnedFolder,
        name: &str,
        content: &str,
        prev: Option<&PinnedRead>,
        before: Commit<'_>,
    ) -> Result<(), ServiceError> {
        let (fd, leaf) = (folder.fd(), c_leaf(name)?);
        let tmp = c_leaf(&format!(".exec-save-{}.tmp", uuid::Uuid::new_v4()))?;
        let flags =
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC;
        let raw = unsafe { libc::openat(fd, tmp.as_ptr(), flags, 0o666 as libc::c_uint) };
        if raw < 0 {
            return Err(save_err(name));
        }
        let mut file = unsafe { File::from_raw_fd(raw) };
        let res = (|| {
            file.write_all(content.as_bytes())
                .map_err(|_| save_err(name))?;
            if let Some(p) = prev {
                file.set_permissions(p.permissions.clone())
                    .map_err(|_| save_err(name))?;
            }
            file.sync_all().map_err(|_| save_err(name))?;
            before()?;
            publish(fd, &tmp, &leaf, prev, name)
        })();
        if res.is_err() {
            unsafe { libc::unlinkat(fd, tmp.as_ptr(), 0) };
            return res;
        }
        folder.sync();
        Ok(())
    }

    pub fn delete_leaf(
        folder: &PinnedFolder,
        name: &str,
        prev: &PinnedRead,
        before: Commit<'_>,
    ) -> Result<(), ServiceError> {
        before()?;
        let (fd, leaf) = (folder.fd(), c_leaf(name)?);
        if !prev.matches_on_disk(fd, &leaf) {
            return Err(conflict(name));
        }
        if unsafe { libc::unlinkat(fd, leaf.as_ptr(), 0) } != 0 {
            return Err(fs_error(format!("{name} could not be removed.")));
        }
        folder.sync();
        Ok(())
    }

    pub fn ensure_absent(folder: &PinnedFolder, name: &str) -> Result<(), ServiceError> {
        match fstat_leaf(folder.fd(), &c_leaf(name)?) {
            Ok(_) => Err(conflict(name)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(read_err(name)),
        }
    }
}

#[cfg(not(unix))]
mod fallback {
    use super::*;

    pub struct PinnedRead {
        pub text: String,
        pub sha256: String,
        permissions: std::fs::Permissions,
    }

    pub fn read_leaf(
        folder: &PinnedFolder,
        name: &str,
    ) -> Result<Option<PinnedRead>, ServiceError> {
        let Some((file, meta)) = folder.open_regular(name)? else {
            return Ok(None);
        };
        let text = decode_editable(&file, meta.len(), name)?;
        let sha256 = sha256_hex(text.as_bytes());
        Ok(Some(PinnedRead {
            text,
            sha256,
            permissions: meta.permissions(),
        }))
    }

    pub fn write_leaf(
        folder: &PinnedFolder,
        name: &str,
        content: &str,
        prev: Option<&PinnedRead>,
        before: Commit<'_>,
    ) -> Result<(), ServiceError> {
        before()?;
        crate::fs::replace_file_atomically(
            folder.path(),
            &folder.path().join(name),
            content,
            prev.map(|p| p.permissions.clone()),
        )
    }

    pub fn delete_leaf(
        folder: &PinnedFolder,
        name: &str,
        _prev: &PinnedRead,
        before: Commit<'_>,
    ) -> Result<(), ServiceError> {
        before()?;
        std::fs::remove_file(folder.path().join(name))
            .map_err(|_| fs_error(format!("{name} could not be removed.")))
    }

    pub fn ensure_absent(folder: &PinnedFolder, name: &str) -> Result<(), ServiceError> {
        match std::fs::symlink_metadata(folder.path().join(name)) {
            Ok(_) => Err(conflict(name)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(read_err(name)),
        }
    }
}
