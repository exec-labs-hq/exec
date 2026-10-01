//! Path policy, root allowlisting, and symlink refusal.

use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathPolicyError {
    SymlinkRefused(PathBuf),
    OutsideAllowedRoot(PathBuf),
    NotFound(PathBuf),
    Io(String),
}

impl std::fmt::Display for PathPolicyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::SymlinkRefused(p) => write!(f, "Symlink traversal refused: {}", p.display()),
            Self::OutsideAllowedRoot(p) => {
                write!(f, "Path is outside allowed root: {}", p.display())
            }
            Self::NotFound(p) => write!(f, "Path not found: {}", p.display()),
            Self::Io(err) => write!(f, "Path I/O error: {}", err),
        }
    }
}

impl std::error::Error for PathPolicyError {}

/// Verifies that a path does not contain symlinks and resides entirely inside an allowed root.
pub fn validate_path(path: &Path, allowed_root: &Path) -> Result<PathBuf, PathPolicyError> {
    if !path.exists() {
        return Err(PathPolicyError::NotFound(path.to_path_buf()));
    }

    let meta = fs::symlink_metadata(path).map_err(|e| PathPolicyError::Io(e.to_string()))?;
    if meta.file_type().is_symlink() {
        return Err(PathPolicyError::SymlinkRefused(path.to_path_buf()));
    }

    let canonical_path = fs::canonicalize(path).map_err(|e| PathPolicyError::Io(e.to_string()))?;
    let canonical_root =
        fs::canonicalize(allowed_root).map_err(|e| PathPolicyError::Io(e.to_string()))?;

    if !canonical_path.starts_with(&canonical_root) {
        return Err(PathPolicyError::OutsideAllowedRoot(path.to_path_buf()));
    }

    Ok(canonical_path)
}

/// Checks whether any component of the path is a symbolic link.
pub fn contains_symlink(path: &Path) -> bool {
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component);
        if let Ok(meta) = fs::symlink_metadata(&current) {
            if meta.file_type().is_symlink() {
                return true;
            }
        }
    }
    false
}
