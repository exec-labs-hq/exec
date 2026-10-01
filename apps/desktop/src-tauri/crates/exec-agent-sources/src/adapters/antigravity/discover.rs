//! Discovery of Antigravity transcript files on disk.

use std::fs;
use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

pub static RELATIVE_BRAIN_ROOTS: &[&str] = &[
    ".gemini/antigravity-cli/brain",
    ".gemini/antigravity/brain",
    ".gemini/antigravity-ide/brain",
];

fn scan_brain_dir(brain_dir: &Path, found: &mut Vec<PathBuf>) {
    if !brain_dir.is_dir() || contains_symlink(brain_dir) {
        return;
    }

    let entries = match fs::read_dir(brain_dir) {
        Ok(iter) => iter,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let conv_dir = entry.path();
        if !conv_dir.is_dir() || contains_symlink(&conv_dir) {
            continue;
        }

        let transcript = conv_dir
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");

        if transcript.is_file() && !contains_symlink(&transcript) {
            found.push(transcript);
        }
    }
}

/// Discovers candidate transcript.jsonl files under the given root (either a resolved brain dir or user home).
pub fn discover_transcripts(root: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();

    // Case 1: root is already a brain directory
    scan_brain_dir(root, &mut found);

    // Case 2: root is user home (or parent containing .gemini), check relative brain roots
    if found.is_empty() {
        for relative in RELATIVE_BRAIN_ROOTS {
            let brain_dir = root.join(relative);
            scan_brain_dir(&brain_dir, &mut found);
        }
    }

    found.sort();
    found
}

/// Checks if any Antigravity directory exists.
pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    for relative in RELATIVE_BRAIN_ROOTS {
        let candidate = user_home.join(relative);
        if candidate.is_dir() && !contains_symlink(&candidate) {
            return Some(candidate);
        }
    }
    None
}
