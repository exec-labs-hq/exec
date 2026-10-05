//! Path construction for one Goal's durable `.exec` directory.

use std::io;
use std::path::{Path, PathBuf};

use crate::exec::resolve_exec_directory;
use crate::exec::runs::safe_component;

const GOAL_DIRECTORY_ERROR: &str = "the Goal directory is not inside the worktree";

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
