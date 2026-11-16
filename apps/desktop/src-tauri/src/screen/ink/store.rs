//! Where the pictures people drew on are kept: `~/exec/overlay-drawings`, so the coding agent can open one.
//!
//! A picture of the person's whole screen is private, so the folder and files are readable by the
//! owner only, and only a bounded number of recent pictures are kept.

use std::fs;
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};

const PREFIX: &str = "drawing-";
const SUFFIX: &str = ".jpg";
/// Most pictures kept.
pub const KEEP_LAST: usize = 50;
/// Pictures older than this are removed.
pub const KEEP_MS: u64 = 7 * 24 * 60 * 60 * 1_000;

fn stamp(name: &str) -> Option<u64> {
    let body = name.strip_prefix(PREFIX)?.strip_suffix(SUFFIX)?;
    let ms = match body.split_once('-') {
        Some((ms, seq)) => {
            seq.parse::<u32>().ok()?;
            ms
        }
        None => body,
    };
    ms.parse().ok()
}

/// Write `jpeg` into `dir` (created if needed) and forget the pictures that are too many or too
/// old. Returns the new file's path.
pub fn save(dir: &Path, jpeg: &[u8], now_ms: u64) -> io::Result<PathBuf> {
    ensure_private_dir(dir)?;
    let (mut file, path) = create_unique_private_file(dir, now_ms)?;
    file.write_all(jpeg)?;
    prune(dir, now_ms);
    Ok(path)
}

fn refuse_if_symlink(path: &Path) -> io::Result<()> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(io::Error::new(
                ErrorKind::InvalidInput,
                "refusing symlink in overlay-drawings path",
            ));
        }
    }
    Ok(())
}

fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    let mut probe = Some(dir);
    while let Some(current) = probe {
        if fs::symlink_metadata(current).is_ok() {
            refuse_if_symlink(current)?;
            break;
        }
        probe = current.parent();
    }
    if let Some(parent) = dir.parent() {
        refuse_if_symlink(parent)?;
    }
    refuse_if_symlink(dir)?;
    create_private_dir(dir)?;
    let meta = fs::symlink_metadata(dir)?;
    if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "overlay-drawings path is not a real directory",
        ));
    }
    tighten_dir_permissions(dir)
}

#[cfg(unix)]
fn create_private_dir(dir: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
}

#[cfg(not(unix))]
fn create_private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)
}

#[cfg(unix)]
fn tighten_dir_permissions(dir: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
}

#[cfg(not(unix))]
fn tighten_dir_permissions(_dir: &Path) -> io::Result<()> {
    Ok(())
}

fn create_unique_private_file(dir: &Path, now_ms: u64) -> io::Result<(fs::File, PathBuf)> {
    for attempt in 0u32..64 {
        let name = if attempt == 0 {
            format!("{PREFIX}{now_ms}{SUFFIX}")
        } else {
            format!("{PREFIX}{now_ms}-{attempt}{SUFFIX}")
        };
        let path = dir.join(name);
        refuse_if_symlink(&path)?;
        match open_new_private_file(&path) {
            Ok(file) => return Ok((file, path)),
            Err(err) if err.kind() == ErrorKind::AlreadyExists => {
                refuse_if_symlink(&path)?;
                continue;
            }
            Err(err) => return Err(err),
        }
    }
    Err(io::Error::new(
        ErrorKind::AlreadyExists,
        "too many drawing files in the same millisecond",
    ))
}

#[cfg(unix)]
fn open_new_private_file(path: &Path) -> io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
}

#[cfg(not(unix))]
fn open_new_private_file(path: &Path) -> io::Result<fs::File> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
}

/// Remove this folder's pictures beyond the newest `KEEP_LAST` or older than `KEEP_MS`. Only files
/// this module names are touched; anything else in the folder is left alone.
pub fn prune(dir: &Path, now_ms: u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut pictures: Vec<(u64, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            if !entry.file_type().is_ok_and(|ft| ft.is_file()) {
                return None;
            }
            let stamp = stamp(entry.file_name().to_str()?)?;
            Some((stamp, entry.path()))
        })
        .collect();
    pictures.sort_by_key(|picture| std::cmp::Reverse(picture.0));
    for (index, (stamp, path)) in pictures.iter().enumerate() {
        if index >= KEEP_LAST || now_ms.saturating_sub(*stamp) > KEEP_MS {
            let _ = fs::remove_file(path);
        }
    }
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
