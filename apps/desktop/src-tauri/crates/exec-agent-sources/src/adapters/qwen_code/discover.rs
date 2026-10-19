//! Discovery for Qwen Code sessions.
//!
//! Qwen Code keeps each project's chats under `~/.qwen/projects/<project>/chats/`. Beside
//! every `<id>.jsonl` it writes `<id>.runtime.json` and, sometimes, `<id>.ledger.jsonl`;
//! only the first is a conversation.

use std::fs;
use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    let projects = user_home.join(".qwen").join("projects");
    (projects.is_dir() && !contains_symlink(&projects)).then_some(projects)
}

pub fn discover_session_files(projects_root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    if !projects_root.is_dir() || contains_symlink(projects_root) {
        return files;
    }
    let Ok(projects) = fs::read_dir(projects_root) else {
        return files;
    };
    for project in projects.flatten() {
        let chats = project.path().join("chats");
        if !chats.is_dir() || contains_symlink(&chats) {
            continue;
        }
        let Ok(entries) = fs::read_dir(&chats) else {
            continue;
        };
        files.extend(
            entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.is_file() && is_chat_file(path) && !contains_symlink(path)),
        );
    }
    files.sort();
    files
}

fn is_chat_file(path: &Path) -> bool {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    name.ends_with(".jsonl") && !name.ends_with(".ledger.jsonl")
}
