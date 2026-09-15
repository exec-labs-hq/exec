use std::path::{Path, PathBuf};

use super::super::types::{FileFingerprint, RepositoryIdentity};
use super::{fingerprint, fingerprint_of};

pub const MAX_UPWARD_LEVELS: usize = 40;
pub const MAX_POINTER_BYTES: usize = 4 * 1024;

/// Resolve the identity of the repository family owning a working directory.
pub fn resolve_identity(working_directory: &Path) -> Option<RepositoryIdentity> {
    resolve_identity_detail(working_directory).map(|(identity, _, _)| identity)
}

/// The same resolution plus the fingerprint it depended on and cacheability.
pub fn resolve_identity_detail(
    working_directory: &Path,
) -> Option<(RepositoryIdentity, FileFingerprint, bool)> {
    let mut current = working_directory.to_path_buf();
    for _ in 0..MAX_UPWARD_LEVELS {
        let dot_git = current.join(".git");
        let Ok(metadata) = std::fs::metadata(&dot_git) else {
            if !current.pop() {
                break;
            }
            continue;
        };
        let entry_fingerprint = fingerprint_of(&metadata)?;
        if metadata.is_dir() {
            return identity_of(&super::common_dir_of(&dot_git))
                .map(|id| (id, entry_fingerprint, true));
        }
        if metadata.is_file() {
            let git_dir = read_gitdir_pointer(&dot_git, &current)?;
            return identity_of(&super::common_dir_of(&git_dir))
                .map(|id| (id, entry_fingerprint, false));
        }
        if !current.pop() {
            break;
        }
    }
    None
}

/// Fingerprint of the nearest git entry without resolving pointers.
pub fn git_entry_fingerprint(working_directory: &Path) -> Option<FileFingerprint> {
    let mut current = working_directory.to_path_buf();
    for _ in 0..MAX_UPWARD_LEVELS {
        if let Ok(metadata) = std::fs::metadata(current.join(".git")) {
            return fingerprint_of(&metadata);
        }
        if !current.pop() {
            break;
        }
    }
    None
}

/// Resolve the shared git directory for a main or linked worktree git directory.
pub fn common_dir_of(git_dir: &Path) -> PathBuf {
    let pointer = git_dir.join("commondir");
    let Some(target) = read_pointer_file(&pointer, None) else {
        return git_dir.to_path_buf();
    };
    if target.is_absolute() {
        target
    } else {
        git_dir.join(target)
    }
}

fn read_gitdir_pointer(dot_git_file: &Path, base: &Path) -> Option<PathBuf> {
    let target = read_pointer_file(dot_git_file, Some("gitdir:"))?;
    Some(if target.is_absolute() {
        target
    } else {
        base.join(target)
    })
}

/// Read one bounded single-path pointer file.
fn read_pointer_file(path: &Path, prefix: Option<&str>) -> Option<PathBuf> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_POINTER_BYTES as u64 {
        return None;
    }
    let contents = std::fs::read_to_string(path).ok()?;
    let line = contents.lines().next()?.trim();
    let value = match prefix {
        Some(prefix) => line.strip_prefix(prefix)?.trim(),
        None => line,
    };
    (!value.is_empty()).then(|| PathBuf::from(value))
}

fn identity_of(git_common_dir: &Path) -> Option<RepositoryIdentity> {
    let fingerprint = fingerprint(git_common_dir)?;
    Some(RepositoryIdentity {
        device: fingerprint.device,
        inode: fingerprint.inode,
    })
}
