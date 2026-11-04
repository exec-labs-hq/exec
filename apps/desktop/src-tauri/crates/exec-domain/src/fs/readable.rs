//! Open only a regular readable file under a pinned native directory.
use std::fs::File;
use std::path::{Component, Path};

use super::library::directory::Directory;

/// Reuse catalog descriptor operations: every component is no-follow and the
/// leaf open is nonblocking. A racing link or FIFO cannot redirect or hang us.
/// The owned handle proves readability; no file contents are read.
pub(crate) fn relative_file_is_readable(root: &Path, relative: &Path) -> bool {
    relative_regular_file(root, relative).is_some()
}

/// Open the regular file at a plain relative path and return the owned descriptor,
/// so callers read exactly the file that was validated.
pub(crate) fn relative_regular_file(root: &Path, relative: &Path) -> Option<File> {
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return None;
    }
    let mut directory = Directory::open(root).ok()?;
    let mut path = root.to_path_buf();
    let mut components = relative.components().peekable();
    while let Some(component) = components.next() {
        let name = component.as_os_str();
        if !directory.regular_or_directory(name).unwrap_or(false) {
            return None;
        }
        let file = directory.child(name).ok()?;
        let metadata = file.metadata().ok()?;
        if components.peek().is_none() {
            return metadata.is_file().then_some(file);
        }
        if !metadata.is_dir() {
            return None;
        }
        path.push(component);
        directory = Directory::from_child(file, path.clone());
    }
    None
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::Read;
    use std::os::unix::fs::symlink;

    fn read(mut file: File) -> String {
        let mut text = String::new();
        file.read_to_string(&mut text).unwrap();
        text
    }

    #[test]
    fn held_descriptor_keeps_original_bytes_after_replacement() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("a");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("f.txt"), "inside").unwrap();
        std::fs::write(root.path().join("outside.txt"), "outside").unwrap();
        let held = relative_regular_file(root.path(), Path::new("a/f.txt")).unwrap();
        std::fs::remove_file(dir.join("f.txt")).unwrap();
        symlink(root.path().join("outside.txt"), dir.join("f.txt")).unwrap();
        assert_eq!(read(held), "inside");
        assert!(relative_regular_file(root.path(), Path::new("a/f.txt")).is_none());
        assert!(!relative_file_is_readable(
            root.path(),
            Path::new("a/f.txt")
        ));
    }

    #[test]
    fn replaced_parent_directory_symlink_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        std::fs::write(other.path().join("f.txt"), "outside").unwrap();
        let dir = root.path().join("a");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("f.txt"), "inside").unwrap();
        let held = relative_regular_file(root.path(), Path::new("a/f.txt")).unwrap();
        std::fs::rename(&dir, root.path().join("moved")).unwrap();
        symlink(other.path(), &dir).unwrap();
        assert_eq!(read(held), "inside");
        assert!(relative_regular_file(root.path(), Path::new("a/f.txt")).is_none());
    }

    #[test]
    fn fifo_and_traversal_are_refused_without_blocking() {
        let root = tempfile::tempdir().unwrap();
        let fifo = std::ffi::CString::new(root.path().join("p").to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        assert!(relative_regular_file(root.path(), Path::new("p")).is_none());
        assert!(relative_regular_file(root.path(), Path::new("../x")).is_none());
        assert!(relative_regular_file(root.path(), Path::new("")).is_none());
    }
}
