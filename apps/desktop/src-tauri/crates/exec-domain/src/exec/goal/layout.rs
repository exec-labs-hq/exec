//! Path construction for one Goal's durable `.exec` directory.

use std::io;
use std::path::{Path, PathBuf};

use crate::exec::resolve_exec_directory;

const GOAL_DIRECTORY_ERROR: &str = "the Goal directory is not inside the worktree";
const RUN_DIRECTORY_ERROR: &str = "the Run directory is not inside the worktree";

/// Match the established report-path component rule for every Goal and Run id.
///
/// The result is always one ordinary path component. In particular, dots never
/// survive, so an input such as `../../etc` cannot name an ancestor.
pub(crate) fn safe_component(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "item".to_string()
    } else {
        cleaned
    }
}

#[cfg(test)]
pub(crate) fn exec_root(root: &Path, create: bool) -> io::Result<PathBuf> {
    resolve_exec_directory(root, &[".exec"], create, GOAL_DIRECTORY_ERROR)
}

pub(crate) fn goal_dir(root: &Path, slug: &str, create: bool) -> io::Result<PathBuf> {
    let slug = safe_component(slug);
    resolve_exec_directory(
        root,
        &[".exec", "goals", &slug],
        create,
        GOAL_DIRECTORY_ERROR,
    )
}

pub(crate) fn run_dir(root: &Path, slug: &str, run_id: &str, create: bool) -> io::Result<PathBuf> {
    let slug = safe_component(slug);
    let run_id = safe_component(run_id);
    resolve_exec_directory(
        root,
        &[".exec", "goals", &slug, "runs", &run_id],
        create,
        RUN_DIRECTORY_ERROR,
    )
}
