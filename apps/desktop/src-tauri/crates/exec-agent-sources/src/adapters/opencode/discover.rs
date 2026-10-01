//! Discovery for OpenCode session files.

use std::fs;
use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    let p = user_home.join(".local").join("share").join("opencode");
    if p.is_dir() && !contains_symlink(&p) {
        Some(p)
    } else {
        let alt = user_home.join(".opencode");
        if alt.is_dir() && !contains_symlink(&alt) {
            Some(alt)
        } else {
            None
        }
    }
}

pub fn discover_session_files(root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let sessions = root.join("sessions");
    let target = if sessions.is_dir() { &sessions } else { root };

    if let Ok(entries) = fs::read_dir(target) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file()
                && path.extension().and_then(|e| e.to_str()) == Some("jsonl")
                && !contains_symlink(&path)
            {
                files.push(path);
            }
        }
    }
    files
}
