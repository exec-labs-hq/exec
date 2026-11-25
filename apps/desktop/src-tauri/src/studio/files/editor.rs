//! Legacy Editor projects were stored with Canvas. Resolve them by exact identity before moving.
use std::path::PathBuf;

use exec_domain::reliability::ServiceError;

use super::{
    errors, manifest, missing, project, project_missing, root, wiring::WiringMove,
    wiring_destination, wiring_location, Grant, Root,
};

/// Only the video editor writes a timeline object, so legacy videos in `canvases/` are
/// distinguished from Design Canvases before resolving or migrating into `editor/`.
pub(crate) fn has_video_timeline(manifest: &manifest::Manifest) -> bool {
    manifest
        .timeline
        .as_ref()
        .is_some_and(serde_json::Value::is_object)
}

pub(crate) fn editor_project(
    grant: &Grant,
    editor: Root,
    slug: &str,
    id: &str,
) -> Result<(Root, PathBuf), ServiceError> {
    if !editor.is_editor() || !manifest::project_id(id) {
        return Err(errors::invalid());
    }
    match project(grant, editor, slug) {
        Ok(path) => {
            if manifest::read(&path)?.id == id {
                return Ok((editor, path));
            }
        }
        Err(error) if error.code == project_missing().code => {}
        Err(error) => return Err(error),
    }
    let legacy = editor.canvas();
    let path = project(grant, legacy, slug)?;
    let manifest = manifest::read(&path)?;
    if manifest.id != id || !has_video_timeline(&manifest) {
        return Err(project_missing());
    }
    Ok((legacy, path))
}

/// Caller owns the native open lock and has unloaded writers to the old directory.
/// Wiring moves first so the destination content is never visible without its generation history.
pub(crate) fn migrate_editor(
    grant: &Grant,
    editor: Root,
    slug: &str,
    id: &str,
) -> Result<PathBuf, ServiceError> {
    if grant.read_only {
        return Err(errors::invalid());
    }
    let (source_root, source) = editor_project(grant, editor, slug, id)?;
    if source_root == editor {
        return Ok(source);
    }
    let target = root(grant, editor, true)?.join(slug);
    if !missing(&target) {
        return Err(ServiceError::new(
            "conflict",
            "This video's Editor folder already exists.",
            false,
        ));
    }
    let content = WiringMove::capture(&source, &target)?;
    let old_wiring = wiring_location(grant, source_root, slug)?;
    let wiring = if missing(&old_wiring) {
        None
    } else {
        let destination = wiring_destination(grant, editor, slug)?;
        let movement = WiringMove::capture(&old_wiring, &destination)?;
        movement.publish_new()?;
        Some(movement)
    };
    if let Err(error) = content.publish_new() {
        if let Some(wiring) = wiring {
            // A concurrent file change must never replace either owner's files.
            let _ = wiring.undo_new();
        }
        return Err(error);
    }
    Ok(target)
}
