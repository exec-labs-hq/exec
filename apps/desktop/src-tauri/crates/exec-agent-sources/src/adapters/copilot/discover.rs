//! Discovery for GitHub Copilot session state.

use std::fs;
use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    let p = user_home.join(".copilot").join("session-state");
    if p.is_dir() && !contains_symlink(&p) {
        Some(p)
    } else {
        None
    }
}

pub fn discover_session_files(session_state_root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    if !session_state_root.is_dir() || contains_symlink(session_state_root) {
        return files;
    }

    if let Ok(entries) = fs::read_dir(session_state_root) {
        for entry in entries.flatten() {
            let session_dir = entry.path();
            if session_dir.is_dir() && !contains_symlink(&session_dir) {
                let events = session_dir.join("events.jsonl");
                if events.is_file() && !contains_symlink(&events) {
                    files.push(events);
                }
            }
        }
    }
    files
}
