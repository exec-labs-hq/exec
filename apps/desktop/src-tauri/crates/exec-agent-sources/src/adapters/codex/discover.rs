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
        } else if path.is_file() && is_session_file(&path) && !contains_symlink(&path) {
            files.push(path);
        }
    }
}

/// A rollout is `<name>.jsonl`. Codex later compresses old ones in place to
/// `<name>.jsonl.zst`, which then hold the only copy of that session.
fn is_session_file(path: &Path) -> bool {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    name.ends_with(".jsonl") || name.ends_with(".jsonl.zst")
}

/// The session's id: the file name without `.jsonl` or `.jsonl.zst`, so a session keeps
/// one id before and after Codex compresses it.
pub fn session_id(path: &Path) -> String {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown");
    name.strip_suffix(".zst")
        .unwrap_or(name)
        .strip_suffix(".jsonl")
        .unwrap_or(name.strip_suffix(".zst").unwrap_or(name))
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_has_the_same_id_plain_or_compressed() {
        let plain = session_id(Path::new("/s/rollout-2026-10-03T22-33-28-01a1.jsonl"));
        let packed = session_id(Path::new("/s/rollout-2026-10-03T22-33-28-01a1.jsonl.zst"));
        assert_eq!(plain, "rollout-2026-10-03T22-33-28-01a1");
        assert_eq!(packed, plain);
        assert_eq!(session_id(Path::new("/s/odd.txt")), "odd.txt");
    }
}
