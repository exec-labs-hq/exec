//! Finds the folder a Cursor project directory name stands for.
//!
//! Cursor names a project's directory after the folder's path, turning every run of
//! characters other than letters and digits into a single `-` (`/Users/me/Repo's/App`
//! becomes `Users-me-Repo-s-App`). The name alone cannot be turned back into a path:
//! `a-b/c` and `a/b-c` read the same. So it is matched against the folders that exist.

use std::fs;
use std::path::{Path, PathBuf};

/// Most directories listed while resolving one name, so a odd name cannot walk a disk.
const MAX_DIRECTORIES_LISTED: usize = 4096;

/// The folder under `base` (the filesystem root in production) that `encoded` names, or
/// `None` when no such folder exists any more. Symlinks are not followed.
pub fn decode_workspace(base: &Path, encoded: &str) -> Option<PathBuf> {
    let mut budget = MAX_DIRECTORIES_LISTED;
    walk(base, encoded, &mut budget)
}

fn walk(dir: &Path, rest: &str, budget: &mut usize) -> Option<PathBuf> {
    if rest.is_empty() || *budget == 0 {
        return None;
    }
    *budget -= 1;
    let mut folders: Vec<(String, PathBuf)> = fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| {
            (
                encode_name(&entry.file_name().to_string_lossy()),
                entry.path(),
            )
        })
        .filter(|(name, _)| !name.is_empty())
        .collect();
    // A fixed order, so a name that fits two folders always resolves to the same one.
    folders.sort();
    for (name, path) in folders {
        if rest == name {
            return Some(path);
        }
        let Some(tail) = rest
            .strip_prefix(name.as_str())
            .and_then(|t| t.strip_prefix('-'))
        else {
            continue;
        };
        if let Some(found) = walk(&path, tail, budget) {
            return Some(found);
        }
    }
    None
}

/// One folder name as Cursor writes it into a project directory name.
fn encode_name(name: &str) -> String {
    let mut encoded = String::new();
    let mut separator_pending = false;
    for character in name.chars() {
        if character.is_ascii_alphanumeric() {
            if separator_pending && !encoded.is_empty() {
                encoded.push('-');
            }
            separator_pending = false;
            encoded.push(character);
        } else {
            separator_pending = true;
        }
    }
    encoded
}
