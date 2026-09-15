use std::path::Path;
use std::sync::Arc;

use crate::reliability::ServiceError;
use crate::store::Store;

use super::{
    ensure_registered_path, fs_error, inspect_file, markdown_worktree, replace_file_atomically,
    FileMetadata, EDITABLE_LIMIT, MARKDOWN_EXTENSION,
};

/// Put one Markdown document back to bytes the person already had.
///
/// This exists because an ordinary save cannot do it. `write_file` requires an
/// existing, editable, in-place file, which is exactly what an abnormal agent
/// turn may have taken away: the document can be gone, replaced by a symbolic
/// link, turned into something binary, or grown past the editor's limit. Those
/// are the cases a restore is *for*, so refusing them would leave a person
/// holding text that only exists in a locked editor.
///
/// It is narrow on purpose. The thread establishes the worktree, the parent
/// folder is resolved and checked for containment before the file name is
/// joined back on, only a Markdown name is accepted, and the write lands
/// through one atomic rename that replaces a link rather than following it.
pub fn restore_markdown_file_in_worktree(
    store: &Arc<Store>,
    user_id: &str,
    thread_id: &str,
    path: &str,
    content: &str,
) -> Result<FileMetadata, ServiceError> {
    if content.len() as u64 > EDITABLE_LIMIT {
        return Err(ServiceError::new(
            "file_too_large",
            "This document is too large to restore in the editor.",
            false,
        ));
    }
    let worktree = markdown_worktree(store, user_id, thread_id, "restoring")?;
    let requested = Path::new(path);
    let name = requested
        .file_name()
        .filter(|_| {
            requested
                .extension()
                .and_then(|value| value.to_str())
                .is_some_and(|value| value.eq_ignore_ascii_case(MARKDOWN_EXTENSION))
        })
        .ok_or_else(|| {
            ServiceError::new(
                "invalid_file",
                "Only Markdown files can be restored here.",
                false,
            )
        })?;
    // The parent is resolved rather than the file, because the file itself
    // may no longer exist - and resolving the file would follow a link the
    // restore is meant to replace.
    let roots = store
        .registered_roots(user_id)
        .map_err(|_| ServiceError::internal())?;
    let parent = requested
        .parent()
        .ok_or_else(|| fs_error("The Markdown document has no parent folder."))?;
    let parent = ensure_registered_path(parent, &roots)
        .map_err(|_| fs_error("The document's folder is unavailable."))?;
    if !parent.starts_with(&worktree) {
        return Err(ServiceError::new(
            "invalid_path",
            "The Markdown document is outside the active workspace.",
            false,
        ));
    }
    let destination = parent.join(name);
    let permissions = destination
        .symlink_metadata()
        .ok()
        .filter(|metadata| metadata.is_file())
        .map(|metadata| metadata.permissions());
    replace_file_atomically(&parent, &destination, content, permissions)?;
    inspect_file(&destination)
}
