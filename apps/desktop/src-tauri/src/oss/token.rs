//! Per-user local credential shared with the local API in Open-Source Mode.
//!
//! The desktop host and the API start independently and in either order, so the credential lives in a
//! `0600` file at a deterministic per-user path. Whichever process starts first creates it with a
//! CSPRNG secret; the other adopts it. A symlink, a file readable by other users, an oversized file, or
//! anything that is not exactly 64 lower-case hex characters is never trusted. The Go twin of this
//! module is `services/api/internal/osstoken`; the two must keep the same on-disk contract.

use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::SystemTime;
pub const FILE_NAME: &str = "oss-local.token";
pub const ENV_FILE: &str = "EXEC_OSS_TOKEN_FILE";
/// 32 bytes of CSPRNG entropy.
const SECRET_BYTES: usize = 32;
const TOKEN_LEN: usize = SECRET_BYTES * 2;
/// A valid file is the token plus a newline; anything larger is refused before it is read.
const MAX_FILE_BYTES: u64 = 256;

/// `EXEC_OSS_TOKEN_FILE` when set and non-empty (isolated QA, tests), else `<data_root>/oss-local.token`.
pub fn path_for(data_root: &Path, override_path: Option<&std::ffi::OsStr>) -> PathBuf {
    match override_path.filter(|value| !value.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => data_root.join(FILE_NAME),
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

/// Caches a validated `0600` 64-hex token and reloads automatically when rotated on disk.
#[derive(Default)]
pub struct CachedToken {
    inner: Mutex<Option<(FileStamp, String)>>,
}

impl CachedToken {
    pub fn load_or_create(&self, path: &Path) -> io::Result<String> {
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.file_type().is_file() && meta.len() <= MAX_FILE_BYTES && !loose_mode(&meta) {
                let stamp = FileStamp::from_meta(&meta);
                let guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
                if let Some((cached_stamp, cached_token)) = guard.as_ref() {
                    if *cached_stamp == stamp {
                        return Ok(cached_token.clone());
                    }
                }
            }
        }
        let fresh = load_or_create(path)?;
        if let Ok(meta) = fs::symlink_metadata(path) {
            let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
            *guard = Some((FileStamp::from_meta(&meta), fresh.clone()));
        }
        Ok(fresh)
    }
}

/// Returns the valid token at `path`, minting a new one when it is missing or invalid.
pub fn load_or_create(path: &Path) -> io::Result<String> {
    match read(path) {
        Ok(token) => Ok(token),
        Err(error) if error.kind() == io::ErrorKind::NotFound => mint(path, true),
        Err(error) if error.kind() == io::ErrorKind::InvalidData => mint(path, false),
        Err(error) => Err(error),
    }
}

/// Reads and validates the token. `NotFound` when absent, `InvalidData` when it must not be trusted.
pub fn read(path: &Path) -> io::Result<String> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.file_type().is_file() || meta.len() > MAX_FILE_BYTES || loose_mode(&meta) {
        return Err(invalid());
    }
    let file = fs::File::open(path)?;
    if !same_file(&meta, &file.metadata()?) {
        return Err(invalid());
    }
    let mut raw = String::new();
    file.take(MAX_FILE_BYTES)
        .read_to_string(&mut raw)
        .map_err(|_| invalid())?;
    let token = raw.trim();
    if is_valid(token) {
        Ok(token.to_owned())
    } else {
        Err(invalid())
    }
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "oss token file is invalid")
}

pub fn is_valid(token: &str) -> bool {
    token.len() == TOKEN_LEN
        && token
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(unix)]
fn loose_mode(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    meta.permissions().mode() & 0o077 != 0
}

#[cfg(not(unix))]
fn loose_mode(_: &fs::Metadata) -> bool {
    false
}

#[cfg(unix)]
fn same_file(left: &fs::Metadata, right: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    left.dev() == right.dev() && left.ino() == right.ino()
}

#[cfg(not(unix))]
fn same_file(_: &fs::Metadata, _: &fs::Metadata) -> bool {
    true
}

fn generate() -> io::Result<String> {
    let mut raw = [0u8; SECRET_BYTES];
    getrandom::getrandom(&mut raw).map_err(|_| io::Error::other("entropy unavailable"))?;
    Ok(raw.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Writes a staged `0600` file, then publishes it. `create_only` uses a hard link, which fails when the
/// other process won the race (atomic create-if-missing); otherwise a rename replaces the invalid file
/// (or a planted symlink itself, never its target).
fn mint(path: &Path, create_only: bool) -> io::Result<String> {
    let dir = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(dir)?;
    let token = generate()?;
    let staging = dir.join(format!(
        ".oss-local-{}-{}.tmp",
        std::process::id(),
        &token[..8]
    ));
    let staged = write_staged(&staging, &token);
    let published = staged.and_then(|()| {
        if create_only {
            fs::hard_link(&staging, path)
        } else {
            fs::rename(&staging, path)
        }
    });
    let _ = fs::remove_file(&staging);
    match published {
        Ok(()) => Ok(token),
        Err(error) if create_only && error.kind() == io::ErrorKind::AlreadyExists => read(path),
        Err(error) => Err(error),
    }
}

fn write_staged(staging: &Path, token: &str) -> io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(staging)?;
    file.write_all(token.as_bytes())?;
    file.write_all(b"\n")?;
    file.sync_all()
}
