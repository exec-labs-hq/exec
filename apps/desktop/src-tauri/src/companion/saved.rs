//! The pill's last position, kept across restarts.
//!
//! One tiny JSON file in the app data folder. A write replaces the whole file in one step, and a
//! file that cannot be used is ignored: the pill then starts in the default corner.

use std::fs;
use std::io::{self, Read, Write};
use std::path::Path;

use super::corner::Corner;
use serde::{Deserialize, Serialize};

pub(super) const FILE_NAME: &str = "companion-position.json";

/// A real file is a few bytes. Refusing a large one keeps a wrong file out of memory.
const MAX_FILE_BYTES: u64 = 1024;
/// Logical points. Far beyond any real arrangement of screens, so a damaged value is refused.
const LIMIT: i32 = 100_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Saved {
    pub x: i32,
    pub y: i32,
    /// Absent in older coordinate-only files; the native placement code migrates those once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corner: Option<Corner>,
}

/// The saved position, or `None` for a first run or a file that is not usable.
pub(super) fn load(path: &Path) -> Option<Saved> {
    if !fs::symlink_metadata(path).ok()?.file_type().is_file() {
        return None;
    }
    let bytes = read_regular(path)?;
    let saved: Saved = serde_json::from_slice(&bytes).ok()?;
    (saved.x.unsigned_abs() <= LIMIT as u32 && saved.y.unsigned_abs() <= LIMIT as u32)
        .then_some(saved)
}

fn read_regular(path: &Path) -> Option<Vec<u8>> {
    #[cfg(unix)]
    let mut file = {
        use std::os::unix::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)
            .ok()?
    };
    #[cfg(not(unix))]
    let mut file = fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.file_type().is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    (&mut file)
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() as u64 <= MAX_FILE_BYTES).then_some(bytes)
}

fn open_staging(path: &Path) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let file = options.open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    Ok(file)
}

/// Replace the file so a reader sees the old or the new content, never half.
pub(super) fn save(path: &Path, saved: Saved) -> io::Result<()> {
    save_with(path, saved, |file, bytes| {
        file.write_all(bytes)?;
        file.sync_all()
    })
}

fn save_with(
    path: &Path,
    saved: Saved,
    flush: impl FnOnce(&mut fs::File, &[u8]) -> io::Result<()>,
) -> io::Result<()> {
    let bytes = serde_json::to_vec(&saved)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "not serializable"))?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let staging = path.with_extension("json.tmp");
    let result = (|| -> io::Result<()> {
        let mut file = open_staging(&staging)?;
        flush(&mut file, &bytes)?;
        drop(file);
        fs::rename(&staging, path)?;
        if let Some(parent) = path.parent() {
            crate::fs::sync_parent_directory(parent);
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&staging);
    }
    result
}

/// A fresh, empty folder for a test, named so parallel tests never share one.
#[cfg(test)]
pub(super) fn scratch(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("exec-companion-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[cfg(test)]
#[path = "saved_tests.rs"]
mod tests;
