//! Discovery for Codex rollout and session files.

use std::fs;
use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("CODEX_HOME") {
        let p = PathBuf::from(custom);
        if p.is_dir() && !contains_symlink(&p) {
            return Some(p);
        }
    }
    let default_dir = user_home.join(".codex");
    if default_dir.is_dir() && !contains_symlink(&default_dir) {
        Some(default_dir)
    } else {
        None
    }
}

pub fn discover_session_files(codex_root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let sessions_dir = codex_root.join("sessions");
    if !sessions_dir.is_dir() || contains_symlink(&sessions_dir) {
        return files;
    }

    collect_jsonl_recursive(&sessions_dir, &mut files, 0);
    files
}

fn collect_jsonl_recursive(dir: &Path, files: &mut Vec<PathBuf>, depth: usize) {
    if depth > 4 {
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() && !contains_symlink(&path) {
            collect_jsonl_recursive(&path, files, depth + 1);
        } else if path.is_file()
            && path.extension().and_then(|e| e.to_str()) == Some("jsonl")
            && !contains_symlink(&path)
        {
            files.push(path);
        }
    }
}
