//! Internal component of workspace-review input capture.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::git;
use crate::paths::{allocate_review_batch_paths, PrivateRoots};

use super::review_ref_name;

/// Erase everything one batch created, on disk and in Git, and say whether it
/// is actually gone.
///
/// Safe to call at any point, including on a batch that was never fully
/// prepared, because both steps treat absence as success. The pin is removed
/// with its expected object so cleanup can never delete a ref it does not own.
///
/// The return value matters. A caller retires its recovery journal on the
/// strength of this answer, and a cleanup that quietly failed would leave an
/// exported copy of someone's source, or a ref in their repository, that
/// nothing remembers to remove.
pub async fn discard_workspace_review(
    worktree: Option<&Path>,
    roots: &PrivateRoots,
    batch_id: &str,
    tree_oid: Option<&str>,
) -> bool {
    let ref_name = review_ref_name(batch_id);
    let unpinned = match worktree {
        Some(worktree) => match git::resolve_ref(worktree, &ref_name).await {
            // Whatever the ref names now, including nothing at all. The
            // expected-object delete keeps this from removing a ref this batch
            // does not own.
            Ok(Some(pinned)) => {
                let expected = tree_oid.unwrap_or(pinned.as_str());
                pinned == expected
                    && git::unpin_review_tree(worktree, &ref_name, &pinned).await
                    // Proven, not assumed: an unpin that reported success but
                    // left the ref behind is the case this guards.
                    && matches!(git::resolve_ref(worktree, &ref_name).await, Ok(None))
            }
            Ok(None) => true,
            Err(_) => false,
        },
        // Without its repository a caller cannot prove an opaque private ref
        // is gone. Keeping the obligation also safely covers partial captures
        // made by an earlier binary that could have pinned before persisting
        // the exact object.
        None => false,
    };
    let paths = allocate_review_batch_paths(roots, batch_id);
    // Read-only metadata files refuse deletion on some configurations, so the
    // guard rail is lifted before the directory is removed.
    relax_permissions(&paths.root);
    let removed = match std::fs::remove_dir_all(&paths.root) {
        Ok(()) => true,
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    };
    unpinned && removed
}

/// Erase every export directory that no live batch owns.
///
/// Run once after a restart, when nothing from a previous process epoch can be
/// live. An orphaned export is a copy of someone's source code with no
/// remaining reason to exist, so it is removed unconditionally rather than left
/// waiting for a lifecycle event that may never arrive.
///
/// The Git pin that went with it is not removed here: this function does not
/// know which repository the batch came from. Durable cleanup reconciliation
/// runs before this archive sweep when that context is still known; otherwise
/// the repository cleanup path removes it when its worktree is archived.
pub fn discard_orphaned_exports(
    roots: &PrivateRoots,
    live_batches: &HashSet<String>,
    current_epoch: &str,
) {
    let Ok(entries) = std::fs::read_dir(&roots.review_cache) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        // Transient scratch has a reserved prefix that an admitted batch id
        // can never contain. It is swept by epoch below rather than here,
        // because a staleness check in this process may be using one of its
        // temporary indexes at this very moment.
        if name.starts_with("scratch-") || live_batches.contains(&name) {
            continue;
        }
        relax_permissions(&entry.path());
        let _ = std::fs::remove_dir_all(entry.path());
    }
    discard_orphaned_scratch(roots, current_epoch);
}

/// Erase every temporary index directory an earlier process epoch left behind.
///
/// A staleness check writes a private index and removes it; a process that dies
/// mid-check does not. Grouping scratch by epoch is what lets this sweep tell
/// "abandoned" from "in use right now" without a lock or a heuristic age.
pub fn discard_orphaned_scratch(roots: &PrivateRoots, current_epoch: &str) {
    let current = format!(
        "scratch-{}",
        crate::paths::safe_path_component(current_epoch)
    );
    let Ok(entries) = std::fs::read_dir(&roots.review_cache) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("scratch-") || name == current {
            continue;
        }
        let _ = std::fs::remove_dir_all(entry.path());
    }
}

/// Where this process may write transient review scratch.
///
/// Partitioned by process epoch so a crash leaves its indexes somewhere a later
/// process can recognize as abandoned and remove unconditionally.
pub fn scratch_directory(roots: &PrivateRoots, process_epoch: &str) -> PathBuf {
    allocate_review_batch_paths(roots, &format!("scratch-{process_epoch}")).indexes
}

pub fn relax_permissions(directory: &Path) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            relax_permissions(&entry.path());
        } else if kind.is_file() {
            if let Ok(metadata) = entry.metadata() {
                let mut permissions = metadata.permissions();
                #[allow(clippy::permissions_set_readonly_false)]
                permissions.set_readonly(false);
                let _ = std::fs::set_permissions(entry.path(), permissions);
            }
        }
    }
}
