//! Discovery for Grok Build session files.

use std::fs;
use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("GROK_HOME") {
        let p = PathBuf::from(custom);
        if p.is_dir() && !contains_symlink(&p) {
            return Some(p);
        }
    }
    let default_dir = user_home.join(".grok").join("sessions");
    if default_dir.is_dir() && !contains_symlink(&default_dir) {
        Some(default_dir)
    } else {
        None
    }
}

pub fn discover_session_files(sessions_root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    if !sessions_root.is_dir() || contains_symlink(sessions_root) {
        return files;
    }

    if let Ok(entries) = fs::read_dir(sessions_root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() && !contains_symlink(&path) {
                let updates = path.join("updates.jsonl");
                if updates.is_file() && !contains_symlink(&updates) {
                    files.push(updates);
                }
            }
        }
    }
    files
}
