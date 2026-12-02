//! Rotation-aware OSS local credential cache and atomic rotation for `execd`.

use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::SystemTime;

pub const FILE_NAME: &str = "oss-local.token";
pub const ENV_TOKEN_FILE: &str = "EXEC_OSS_TOKEN_FILE";
pub const OSS_LOCAL_USER_ID: &str = "user_osslocal";
const SECRET_BYTES: usize = 32;
const TOKEN_LEN: usize = SECRET_BYTES * 2;
const MAX_FILE_BYTES: u64 = 256;

pub fn resolve_token_path(data_root: &Path) -> PathBuf {
    match std::env::var_os(ENV_TOKEN_FILE).filter(|v| !v.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => data_root.join(FILE_NAME),
    }
}

/// Atomically mints and publishes a fresh `0600` 64-hex token at `path`.
pub fn rotate_token_file(path: &Path) -> io::Result<String> {
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    create_private_dir_all(dir)?;
    let mut raw = [0u8; SECRET_BYTES];
    getrandom::getrandom(&mut raw).map_err(|_| io::Error::other("entropy unavailable"))?;
    let token: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    let staging = dir.join(format!(
        ".oss-local-{}-{}.tmp",
        std::process::id(),
        &token[..8]
    ));
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let write_res = (|| -> io::Result<()> {
        let mut file = opts.open(&staging)?;
        file.write_all(token.as_bytes())?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        fs::rename(&staging, path)?;
        #[cfg(unix)]
        if let Ok(parent_fd) = fs::File::open(dir) {
            let _ = parent_fd.sync_all();
        }
        Ok(())
    })();
    if write_res.is_err() {
        let _ = fs::remove_file(&staging);
    }
    write_res.map(|()| token)
}

pub fn read_validated_token(path: &Path) -> io::Result<String> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.file_type().is_file() || meta.len() > MAX_FILE_BYTES || untrusted(&meta) {
        return Err(invalid());
    }
    let file = open_nofollow(path)?;
    let opened = file.metadata()?;
    if !opened.file_type().is_file()
        || opened.len() > MAX_FILE_BYTES
        || !same_inode(&meta, &opened)
        || untrusted(&opened)
    {
        return Err(invalid());
    }
    let mut raw = String::new();
    file.take(MAX_FILE_BYTES + 1)
        .read_to_string(&mut raw)
        .map_err(|_| invalid())?;
    let token = raw.trim();
    if token.len() == TOKEN_LEN
        && token
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    {
        Ok(token.to_owned())
    } else {
        Err(invalid())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    modified: Option<SystemTime>,
    len: u64,
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
}

impl FileStamp {
    fn from_meta(meta: &fs::Metadata) -> Self {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Self {
            modified: meta.modified().ok(),
            len: meta.len(),
            #[cfg(unix)]
            dev: meta.dev(),
            #[cfg(unix)]
            ino: meta.ino(),
        }
    }
}

pub struct OssTokenCache {
    path: PathBuf,
    inner: Mutex<Option<(FileStamp, String)>>,
}

impl OssTokenCache {
    pub fn new(data_root: &Path) -> Self {
        Self::for_path(resolve_token_path(data_root))
    }

    pub fn for_path(path: PathBuf) -> Self {
        Self {
            path,
            inner: Mutex::new(None),
        }
    }

    pub fn get(&self) -> Option<String> {
        let meta = fs::symlink_metadata(&self.path).ok()?;
        if !meta.file_type().is_file() || meta.len() > MAX_FILE_BYTES || untrusted(&meta) {
            return None;
        }
        let stamp = FileStamp::from_meta(&meta);
        {
            let guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some((cached_stamp, cached_token)) = guard.as_ref() {
                if *cached_stamp == stamp {
                    return Some(cached_token.clone());
                }
            }
        }
        let fresh = read_validated_token(&self.path).ok()?;
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        if guard.as_ref().is_some_and(|(_, prev)| prev != &fresh) {
            tracing::info!(target: "oss-backend", "reloaded rotated oss local token");
        }
        *guard = Some((stamp, fresh.clone()));
        Some(fresh)
    }
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid oss token file")
}

fn create_private_dir_all(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(dir)
    }
}

#[cfg(unix)]
fn open_nofollow(path: &Path) -> io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
}

#[cfg(not(unix))]
fn open_nofollow(path: &Path) -> io::Result<fs::File> {
    fs::File::open(path)
}

#[cfg(unix)]
fn untrusted(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    (meta.permissions().mode() & 0o077 != 0) || (meta.uid() != unsafe { libc::geteuid() })
}

#[cfg(not(unix))]
fn untrusted(_: &fs::Metadata) -> bool {
    false
}

#[cfg(unix)]
fn same_inode(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

#[cfg(not(unix))]
fn same_inode(_: &fs::Metadata, _: &fs::Metadata) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_reloads_rotated_token_and_rejects_loose_permissions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let first = rotate_token_file(&path).unwrap();
        let cache = OssTokenCache::for_path(path.clone());
        assert_eq!(cache.get().as_deref(), Some(first.as_str()));

        let second = rotate_token_file(&path).unwrap();
        assert_ne!(first, second);
        assert_eq!(cache.get().as_deref(), Some(second.as_str()));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
            assert!(cache.get().is_none());
        }
    }
}
