//! The folder of one saved canvas or video, so its own `AGENTS.md` can carry that tab's style.
//!
//! The name is checked as a single path segment and every step down from the base folder is opened
//! as a no-follow directory descriptor, so a link or later directory swap can never send a read or
//! save outside the base. The folder must already hold the resource's manifest.
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::exec::valid_slug;
use crate::manifests::canvas::FILE as CANVAS_MANIFEST;
use crate::reliability::ServiceError;

use super::fs_error;
use super::library::directory::Directory;

/// A tab's style travels in the result of every open, so it stays short enough to read in one glance.
pub const MAX_STYLE_BYTES: usize = 8_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StudioSurface {
    Canvas,
    Editor,
}

impl StudioSurface {
    fn collection(self) -> &'static str {
        match self {
            Self::Canvas => "canvases",
            Self::Editor => "editor",
        }
    }
}

/// Pinned directory handle (`O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC` via `Directory`) plus display path.
pub struct PinnedFolder {
    dir: Directory,
    path: PathBuf,
}

impl PinnedFolder {
    pub fn open(path: &Path) -> Result<Self, ServiceError> {
        let unavail = || {
            ServiceError::new(
                "workspace_unavailable",
                "The workspace folder is unavailable.",
                false,
            )
        };
        let dir = Directory::open(path).map_err(|err| match err.kind() {
            io::ErrorKind::NotFound
            | io::ErrorKind::NotADirectory
            | io::ErrorKind::PermissionDenied => unavail(),
            #[cfg(unix)]
            _ if err.raw_os_error() == Some(libc::ELOOP) => unavail(),
            _ => fs_error("The workspace folder could not be opened."),
        })?;
        Ok(Self {
            dir,
            path: path.to_path_buf(),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn child_dir(&self, name: &str) -> io::Result<Self> {
        #[cfg(unix)]
        {
            use std::os::fd::FromRawFd;
            let c_name =
                std::ffi::CString::new(name.as_bytes()).map_err(|_| io::ErrorKind::InvalidInput)?;
            let flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
            let raw = unsafe { libc::openat(self.fd(), c_name.as_ptr(), flags) };
            if raw < 0 {
                return Err(io::Error::last_os_error());
            }
            let next = self.path.join(name);
            Ok(Self {
                dir: Directory::from_child(unsafe { File::from_raw_fd(raw) }, next.clone()),
                path: next,
            })
        }
        #[cfg(not(unix))]
        {
            let next = self.path.join(name);
            Ok(Self {
                dir: Directory::open(&next)?,
                path: next,
            })
        }
    }

    fn has_regular_file(&self, name: &str) -> bool {
        #[cfg(unix)]
        {
            let Ok(c_name) = std::ffi::CString::new(name.as_bytes()) else {
                return false;
            };
            let mut st = unsafe { std::mem::zeroed::<libc::stat>() };
            let flags = libc::AT_SYMLINK_NOFOLLOW;
            let found = unsafe { libc::fstatat(self.fd(), c_name.as_ptr(), &mut st, flags) == 0 };
            found && (st.st_mode & libc::S_IFMT) == libc::S_IFREG
        }
        #[cfg(not(unix))]
        {
            let _ = &self.dir;
            self.path
                .join(name)
                .symlink_metadata()
                .is_ok_and(|meta| !meta.file_type().is_symlink() && meta.is_file())
        }
    }

    #[cfg(unix)]
    pub(super) fn fd(&self) -> std::os::fd::RawFd {
        use std::os::fd::AsRawFd;
        self.dir.as_file().as_raw_fd()
    }

    pub(super) fn sync(&self) {
        #[cfg(unix)]
        let _ = self.dir.as_file().sync_all();
    }

    pub(super) fn open_regular(
        &self,
        name: &str,
    ) -> Result<Option<(File, std::fs::Metadata)>, ServiceError> {
        let not_editable = || {
            ServiceError::new(
                "instructions_not_editable",
                format!("{name} is a link or a folder. Edit the file it points to instead."),
                false,
            )
        };
        let read_err = || fs_error(format!("{name} could not be read."));
        #[cfg(unix)]
        {
            use std::os::fd::FromRawFd;
            let leaf = std::ffi::CString::new(name.as_bytes()).map_err(|_| read_err())?;
            let flags = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
            let raw = unsafe { libc::openat(self.fd(), leaf.as_ptr(), flags) };
            if raw < 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::NotFound {
                    return Ok(None);
                }
                if matches!(
                    err.raw_os_error(),
                    Some(libc::ELOOP | libc::EISDIR | libc::ENOTDIR)
                ) {
                    return Err(not_editable());
                }
                return Err(read_err());
            }
            let file = unsafe { File::from_raw_fd(raw) };
            let meta = file.metadata().map_err(|_| read_err())?;
            meta.file_type()
                .is_file()
                .then_some(Some((file, meta)))
                .ok_or_else(not_editable)
        }
        #[cfg(not(unix))]
        {
            let path = self.path.join(name);
            let meta = match std::fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(_) => return Err(read_err()),
            };
            if meta.file_type().is_symlink() || !meta.file_type().is_file() {
                return Err(not_editable());
            }
            Ok(Some((File::open(&path).map_err(|_| read_err())?, meta)))
        }
    }
}

fn unavailable() -> ServiceError {
    ServiceError::new(
        "style_unavailable",
        "Save this first, then set its style.",
        false,
    )
}

/// Pinned `base/<canvases|editor>/<slug>` when it is a saved resource folder inside `base`.
pub fn studio_folder_pinned(
    base: &Path,
    surface: StudioSurface,
    slug: &str,
) -> Result<PinnedFolder, ServiceError> {
    if !valid_slug(slug) {
        return Err(unavailable());
    }
    let root = PinnedFolder::open(base).map_err(|_| unavailable())?;
    let collection = root
        .child_dir(surface.collection())
        .map_err(|_| unavailable())?;
    let folder = collection.child_dir(slug).map_err(|_| unavailable())?;
    if folder.has_regular_file(CANVAS_MANIFEST) {
        Ok(folder)
    } else {
        Err(unavailable())
    }
}

/// `base/<canvases|editor>/<slug>` when it is a saved resource folder inside `base`.
pub fn studio_folder(
    base: &Path,
    surface: StudioSurface,
    slug: &str,
) -> Result<PathBuf, ServiceError> {
    studio_folder_pinned(base, surface, slug).map(|folder| folder.path().to_path_buf())
}
#[cfg(test)]
#[path = "agent_instructions_scope_tests.rs"]
mod tests;
