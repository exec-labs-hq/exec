//! Discovery for Cursor agent transcripts and state.

use std::fs;
use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    let p = user_home.join(".cursor");
    if p.is_dir() && !contains_symlink(&p) {
        Some(p)
    } else {
        None
    }
}

pub fn discover_session_files(cursor_root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let transcripts = cursor_root.join("transcripts");
    if !transcripts.is_dir() || contains_symlink(&transcripts) {
        return files;
    }

    if let Ok(entries) = fs::read_dir(transcripts) {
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
