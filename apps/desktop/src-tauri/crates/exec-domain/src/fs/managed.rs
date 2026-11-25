//! Saved Canvas, Editor and Artifact folders are owned by their resource workflows.
//!
//! A generic Files rename or trash would move the folder out from under its registered slug and
//! leave the resource missing. Ownership is read from the disk, never from a UI catalogue: a
//! direct child of a collection folder that holds a resource manifest is managed, and so is any
//! collection or ancestor that would carry a managed folder with it.

use std::path::Path;

use crate::manifests::{
    artifact::MANIFEST_FILE as ARTIFACT_MANIFEST, canvas::FILE as CANVAS_MANIFEST,
};
use crate::reliability::ServiceError;

/// Collection folders, relative to the worktree: saved content first, then its `.exec` wiring.
const COLLECTIONS: &[&str] = &[
    "canvases",
    "editor",
    "artifacts",
    ".exec/design",
    ".exec/editor",
    ".exec/artifacts",
];

fn holds_manifest(folder: &Path) -> bool {
    [CANVAS_MANIFEST, ARTIFACT_MANIFEST]
        .iter()
        .any(|name| folder.join(name).is_file())
}

fn has_managed_child(collection: &Path) -> bool {
    std::fs::read_dir(collection)
        .map(|entries| {
            entries
                .flatten()
                .any(|entry| entry.path().is_dir() && holds_manifest(&entry.path()))
        })
        .unwrap_or(false)
}

/// Whether moving or deleting `entry` (a canonical path inside `worktree`) would orphan a managed resource.
pub fn is_managed_resource_path(worktree: &Path, entry: &Path) -> bool {
    COLLECTIONS.iter().any(|relative| {
        let collection = worktree.join(relative);
        let inside = entry.parent() == Some(collection.as_path()) && holds_manifest(entry);
        let carries = (entry == collection || collection.starts_with(entry))
            && has_managed_child(&collection);
        inside || carries
    })
}

/// The refusal for a generic rename or trash of a managed resource folder.
pub fn refuse_managed_resource(worktree: &Path, entry: &Path) -> Result<(), ServiceError> {
    if is_managed_resource_path(worktree, entry) {
        return Err(ServiceError::new(
            "resource_managed",
            "This belongs to a saved canvas, video or artifact. Rename it from its title instead.",
            false,
        ));
    }
    Ok(())
}

#[cfg(test)]
#[path = "managed_tests.rs"]
mod tests;
