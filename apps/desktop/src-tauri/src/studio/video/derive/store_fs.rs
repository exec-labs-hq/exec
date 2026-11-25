//! O_NOFOLLOW DirectoryChain-verified directory creation and atomic file writes for derived media.
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use super::{DeriveRecipe, MAX_FAILED_MARKER_BYTES};
use crate::studio::checked_file::DirectoryChain;
use crate::studio::file_io;
use crate::studio::manifest::sha1_hex;

fn invalid_path_err(msg: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, msg)
}

fn create_verified_child(parent: &Path, name: &str) -> io::Result<PathBuf> {
    let chain = DirectoryChain::capture(parent).map_err(|_| invalid_path_err("invalid parent"))?;
    let child = parent.join(name);
    match fs::create_dir(&child) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
        Err(err) => return Err(err),
    }
    chain
        .verify()
        .map_err(|_| invalid_path_err("parent changed"))?;
    file_io::directory(&child, false).map_err(|_| invalid_path_err("invalid child directory"))
}

pub(crate) fn ensure_derived_hash_dir(
    derived_root: &Path,
    hash: &str,
    allow_create_media: bool,
) -> io::Result<PathBuf> {
    if !sha1_hex(hash) {
        return Err(invalid_path_err("invalid media hash"));
    }
    let verified_root = if derived_root.symlink_metadata().is_ok() {
        file_io::directory(derived_root, false)
            .map_err(|_| invalid_path_err("invalid derived root"))?
    } else {
        let parent = derived_root
            .parent()
            .ok_or_else(|| invalid_path_err("missing derived parent"))?;
        let leaf = derived_root
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| invalid_path_err("invalid derived leaf"))?;
        let verified_parent = if parent.file_name().and_then(|s| s.to_str()) == Some("media") {
            let project_dir = parent
                .parent()
                .ok_or_else(|| invalid_path_err("missing project directory"))?;
            let verified_project = file_io::directory(project_dir, false).map_err(|_| {
                io::Error::new(io::ErrorKind::NotFound, "project directory missing")
            })?;
            if allow_create_media {
                create_verified_child(&verified_project, "media")?
            } else {
                file_io::directory(parent, false).map_err(|_| {
                    io::Error::new(io::ErrorKind::NotFound, "media directory missing")
                })?
            }
        } else {
            file_io::directory(parent, false)
                .map_err(|_| io::Error::new(io::ErrorKind::NotFound, "parent directory missing"))?
        };
        create_verified_child(&verified_parent, leaf)?
    };
    create_verified_child(&verified_root, hash)
}

fn write_atomic_in_verified_dir(parent: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    let chain = DirectoryChain::capture(parent).map_err(|_| invalid_path_err("invalid parent"))?;
    let dest = parent.join(name);
    if let Ok(meta) = dest.symlink_metadata() {
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(invalid_path_err("destination is not a regular file"));
        }
    }
    let part = parent.join(format!(".{name}.{}.part", uuid::Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let mut file = options.open(&part)?;
    let write_res = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    if let Err(err) = write_res {
        let _ = fs::remove_file(&part);
        return Err(err);
    }
    if chain.verify().is_err() {
        let _ = fs::remove_file(&part);
        return Err(invalid_path_err("parent directory changed during write"));
    }
    if let Err(err) = fs::rename(&part, &dest) {
        let _ = fs::remove_file(&part);
        return Err(err);
    }
    exec_domain::fs::sync_parent_directory(parent);
    Ok(())
}

pub fn write_atomic_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| invalid_path_err("missing parent"))?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| invalid_path_err("invalid filename"))?;
    let verified_parent = match (parent.parent(), parent.file_name().and_then(|n| n.to_str())) {
        (Some(root), Some(hash)) if sha1_hex(hash) => ensure_derived_hash_dir(root, hash, true)?,
        _ => file_io::directory(parent, false).map_err(|_| invalid_path_err("invalid parent"))?,
    };
    write_atomic_in_verified_dir(&verified_parent, name, bytes)
}

pub fn write_failed_marker(
    derived_root: &Path,
    hash: &str,
    recipe: DeriveRecipe,
    stderr_tail: &str,
) -> io::Result<()> {
    let verified_dir = ensure_derived_hash_dir(derived_root, hash, false)?;
    let bounded = tail_utf8(stderr_tail, MAX_FAILED_MARKER_BYTES);
    let marker_name = format!("{}.failed", recipe.as_str());
    write_atomic_in_verified_dir(&verified_dir, &marker_name, bounded.as_bytes())
}

fn tail_utf8(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut start = text.len() - max_bytes;
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}
