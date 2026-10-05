//! Path construction for one Loop's durable `.exec` directory.

use std::io;
use std::path::{Path, PathBuf};

use crate::exec::resolve_exec_directory;
use crate::exec::runs::safe_component;

const LOOP_DIRECTORY_ERROR: &str = "the Loop directory is not inside the worktree";

#[cfg(test)]
pub(crate) fn exec_root(root: &Path, create: bool) -> io::Result<PathBuf> {
    resolve_exec_directory(root, &[".exec"], create, LOOP_DIRECTORY_ERROR)
}

pub(crate) fn loop_dir(root: &Path, slug: &str, create: bool) -> io::Result<PathBuf> {
    let slug = safe_component(slug);
    resolve_exec_directory(
        root,
        &[".exec", "loops", &slug],
        create,
        LOOP_DIRECTORY_ERROR,
    )
}
