//! Internal component of workspace-review input capture.

use std::path::{Component, Path, PathBuf};

use crate::git::TreeEntry;

use super::CaptureRefusal;

/// Resolve a symbolic link target lexically, without touching the filesystem.
///
/// Lexical on purpose. The target may not exist yet, and asking the filesystem
/// would follow whatever happens to be there at that instant, which is exactly
/// the race a link check is supposed to close. Returns `None` when the link
/// leaves its root, which includes every absolute target.
pub fn resolve_within(root_relative_parent: &Path, target: &Path) -> Option<PathBuf> {
    if target.is_absolute() {
        return None;
    }
    let mut resolved: Vec<std::ffi::OsString> = root_relative_parent
        .components()
        .filter_map(|component| match component {
            Component::Normal(part) => Some(part.to_owned()),
            _ => None,
        })
        .collect();
    for component in target.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                // Popping past the root is the escape this check exists for.
                resolved.pop()?;
            }
            Component::Normal(part) => resolved.push(part.to_owned()),
            // A root or prefix component inside a relative path is malformed.
            Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(resolved.iter().collect())
}

/// Refuse any exported link that can leave its own source directory.
///
/// `checkout-index` writes link entries without following them, so the export
/// itself is safe. A later reviewer, however, will happily follow one, and a
/// link to `/Users/someone/.ssh/id_ed25519` would turn a source-only export
/// into a credential read. Only the tree's own link entries are inspected, so
/// this stays a narrow safety check rather than a second walk of the export.
pub fn verify_symlinks(source_root: &Path, entries: &[TreeEntry]) -> Result<(), CaptureRefusal> {
    for entry in entries.iter().filter(|entry| entry.is_symlink()) {
        let link = source_root.join(&entry.path);
        let Ok(target) = std::fs::read_link(&link) else {
            // The tree says this is a link and the export disagrees. That is not
            // a shape this code understands, so it refuses rather than guessing.
            return Err(CaptureRefusal::UnsafeSymlink);
        };
        let parent = Path::new(&entry.path).parent().unwrap_or(Path::new(""));
        if resolve_within(parent, &target).is_none() {
            return Err(CaptureRefusal::UnsafeSymlink);
        }
    }
    Ok(())
}
