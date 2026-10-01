//! Discovery for Hermes state.db.

use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("HERMES_HOME") {
        let p = PathBuf::from(custom);
        if p.is_dir() && !contains_symlink(&p) {
            return Some(p);
        }
    }
    let default_dir = user_home.join(".hermes");
    if default_dir.is_dir() && !contains_symlink(&default_dir) {
        Some(default_dir)
    } else {
        None
    }
}
