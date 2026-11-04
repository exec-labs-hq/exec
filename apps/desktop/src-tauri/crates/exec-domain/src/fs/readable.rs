//! Open only a regular readable file under a pinned native directory.
use std::path::{Component, Path};

use super::library::directory::Directory;

/// Reuse catalog descriptor operations: every component is no-follow and the
/// leaf open is nonblocking. A racing link or FIFO cannot redirect or hang us.
/// The owned handle proves readability; no file contents are read.
pub(crate) fn relative_file_is_readable(root: &Path, relative: &Path) -> bool {
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return false;
    }
    let Ok(mut directory) = Directory::open(root) else {
        return false;
    };
    let mut path = root.to_path_buf();
    let mut components = relative.components().peekable();
    while let Some(component) = components.next() {
        let name = component.as_os_str();
        if !directory.regular_or_directory(name).unwrap_or(false) {
            return false;
        }
        let Ok(file) = directory.child(name) else {
            return false;
        };
        let Ok(metadata) = file.metadata() else {
            return false;
        };
        if components.peek().is_none() {
            return metadata.is_file();
        }
        if !metadata.is_dir() {
            return false;
        }
        path.push(component);
        directory = Directory::from_child(file, path.clone());
    }
    false
}
