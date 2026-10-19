//! Discovery for Cursor agent transcripts.
//!
//! Cursor keeps each agent session at
//! `~/.cursor/projects/<project>/agent-transcripts/<id>/<id>.jsonl`. Sub-agent
//! transcripts sit deeper, under the session's own folder, and are not read.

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
    let projects = cursor_root.join("projects");
    if !projects.is_dir() || contains_symlink(&projects) {
        return files;
    }
    for project in subdirectories(&projects) {
        for session in subdirectories(&project.join("agent-transcripts")) {
            let Some(id) = session.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            let transcript = session.join(format!("{id}.jsonl"));
            if transcript.is_file() && !contains_symlink(&transcript) {
                files.push(transcript);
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
