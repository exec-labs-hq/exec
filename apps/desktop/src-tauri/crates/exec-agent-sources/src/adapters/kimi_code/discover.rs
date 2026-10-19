//! Discovery for Kimi Code sessions.
//!
//! Kimi Code keeps sessions at `<home>/sessions/<workspace>/<session>/`. Each has a
//! `state.json` and one journal per agent at `agents/<agent>/wire.jsonl`. Only the `main`
//! agent's journal is read: sub-agents report back to it as tool results.

use std::fs;
use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    let home = std::env::var_os("KIMI_CODE_HOME")
        .filter(|value| !value.is_empty())
        .map_or_else(|| user_home.join(".kimi-code"), PathBuf::from);
    let sessions = home.join("sessions");
    (sessions.is_dir() && !contains_symlink(&sessions)).then_some(sessions)
}

pub fn discover_session_files(sessions_root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    if !sessions_root.is_dir() || contains_symlink(sessions_root) {
        return files;
    }
    for workspace in subdirectories(sessions_root) {
        for session in subdirectories(&workspace) {
            let wire = session.join("agents").join("main").join("wire.jsonl");
            if wire.is_file() && !contains_symlink(&wire) {
                files.push(wire);
            }
        }
    }
    files.sort();
    files
}

/// The session folder a main journal belongs to: `<session>/agents/main/wire.jsonl`.
pub fn session_dir(wire: &Path) -> Option<&Path> {
    wire.parent()?.parent()?.parent()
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
