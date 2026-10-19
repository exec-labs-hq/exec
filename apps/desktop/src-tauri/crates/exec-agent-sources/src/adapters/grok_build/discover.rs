//! Discovery for Grok Build sessions.
//!
//! Grok keeps each session at `<home>/sessions/<url-encoded folder>/<session>/`, with the
//! conversation in `chat_history.jsonl` and facts about the session in `summary.json`.
//! `events.jsonl` beside them is startup and phase telemetry, not conversation.

use std::fs;
use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    let home = std::env::var_os("GROK_HOME")
        .filter(|value| !value.is_empty())
        .map_or_else(|| user_home.join(".grok"), PathBuf::from);
    let sessions = home.join("sessions");
    (sessions.is_dir() && !contains_symlink(&sessions)).then_some(sessions)
}

pub fn discover_session_files(sessions_root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    if !sessions_root.is_dir() || contains_symlink(sessions_root) {
        return files;
    }
    for folder in subdirectories(sessions_root) {
        for session in subdirectories(&folder) {
            let chat = session.join("chat_history.jsonl");
            if chat.is_file() && !contains_symlink(&chat) {
                files.push(chat);
            }
        }
    }
    files.sort();
    files
}

fn subdirectories(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir() && !contains_symlink(path))
        .collect()
}
