//! Discovery for Command Code project sessions.

use std::fs;
use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    let p = user_home.join(".commandcode").join("projects");
    if p.is_dir() && !contains_symlink(&p) {
        Some(p)
    } else {
        None
    }
}

pub fn discover_session_files(projects_root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    if !projects_root.is_dir() || contains_symlink(projects_root) {
        return files;
    }

    if let Ok(entries) = fs::read_dir(projects_root) {
        for entry in entries.flatten() {
            let project_dir = entry.path();
            if project_dir.is_dir() && !contains_symlink(&project_dir) {
                if let Ok(sub_entries) = fs::read_dir(&project_dir) {
                    for sub in sub_entries.flatten() {
                        let path = sub.path();
                        if path.is_file() && is_session_file(&path) && !contains_symlink(&path) {
                            files.push(path);
                        }
                    }
                }
            }
        }
    }
    files
}

/// A conversation is `<id>.jsonl`. Command Code keeps `<id>.checkpoints.jsonl` beside it,
/// which is bookkeeping and would otherwise be read as a session of its own.
fn is_session_file(path: &Path) -> bool {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    name.ends_with(".jsonl") && !name.ends_with(".checkpoints.jsonl")
}
