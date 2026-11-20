//! Publishing and discarding unsaved canvases (contracts 11.11). Both work on a closed project only; the
//! caller has already waited for it to be idle and released it.
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::{
    candidate_names, move_wiring, project, project_missing, root, saved_wiring_destination,
    wiring_location, Root,
};
use crate::studio::{authority::Grant, file_io, host::errors, manifest, no_replace};

/// The draft folder `slug` and its manifest, or `None` when the folder is gone. A forged slug or an
/// unreadable manifest is an error, never `None`.
fn draft_folder(
    grant: &Grant,
    slug: &str,
) -> Result<Option<(PathBuf, manifest::Manifest)>, ServiceError> {
    match project(grant, Root::Drafts, slug) {
        Ok(folder) => {
            let manifest = manifest::read(&folder)?;
            Ok(Some((folder, manifest)))
        }
        Err(error) if error.code == project_missing().code => Ok(None),
        Err(error) => Err(error),
    }
}

/// The draft folder `slug`, checked to hold the canvas `project_id`. Anything else is refused, so a stale
/// or forged slug can never move or delete another canvas.
fn draft(
    grant: &Grant,
    slug: &str,
    project_id: &str,
) -> Result<(PathBuf, manifest::Manifest), ServiceError> {
    let (folder, manifest) = draft_folder(grant, slug)?.ok_or_else(project_missing)?;
    if manifest.id != project_id {
        return Err(errors::invalid());
    }
    Ok((folder, manifest))
}

/// Moves the draft into `canvases/` under a free name derived from its title and returns that name. The
/// rename never replaces anything (a name taken meanwhile moves on to the next), and both roots sit in the
/// same Exec volume, so it is atomic: any failure leaves the draft where it was. Its wiring follows.
pub(crate) fn publish_draft(
    grant: &Grant,
    slug: &str,
    project_id: &str,
) -> Result<String, ServiceError> {
    let (source, manifest) = draft(grant, slug, project_id)?;
    let destination_root = root(grant, Root::Saved, true)?;
    for candidate in candidate_names(&manifest.title)? {
        match no_replace::publish(&source, &destination_root.join(&candidate)) {
            Ok(()) => {
                carry_wiring(grant, slug, &candidate);
                return Ok(candidate);
            }
            Err(error) if error.code == "name_taken" => {}
            Err(error) => return Err(error),
        }
    }
    Err(errors::busy())
}

/// Removes one draft folder. Only ever a person's explicit choice not to save.
/// Idempotent: when the folder is gone, or now holds a different canvas, the canvas the caller names no
/// longer exists, so there is nothing to remove and the other canvas is left untouched. This is what lets
/// a tab whose draft was replaced or removed still be closed.
pub(crate) fn discard_draft(
    grant: &Grant,
    slug: &str,
    project_id: &str,
) -> Result<(), ServiceError> {
    match draft_folder(grant, slug)? {
        Some((folder, manifest)) if manifest.id == project_id => {
            std::fs::remove_dir_all(folder).map_err(|_| errors::unavailable())?;
            if let Some(wiring) = draft_wiring(grant, slug) {
                // The draft is already gone; leftover wiring is ignored by any later canvas.
                let _ = std::fs::remove_dir_all(wiring);
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

/// Conservative proof for a draft that has no admitted Studio session.
pub(crate) fn require_empty_canvas(
    grant: &Grant,
    slug: &str,
    project_id: &str,
) -> Result<(), ServiceError> {
    let Some((folder, manifest)) = draft_folder(grant, slug)? else {
        return Ok(());
    };
    if manifest.id != project_id {
        return Ok(());
    }
    if !manifest.media.is_empty() || manifest.timeline.is_some() {
        return Err(nonempty());
    }
    let wiring = wiring_location(grant, Root::Drafts, slug)?;
    check_empty_wiring(&wiring)?;
    let until = std::time::Instant::now() + std::time::Duration::from_secs(1);
    for page in manifest.pages {
        if std::time::Instant::now() >= until {
            return Err(nonempty());
        }
        // An empty page has one small metadata row. A larger or uncertain file is preserved.
        let bytes = file_io::read(&folder, Path::new(&page.file), 4096).map_err(|_| nonempty())?;
        let text = std::str::from_utf8(&bytes).map_err(|_| nonempty())?;
        let mut records = text.lines().filter(|line| !line.trim().is_empty());
        let header: serde_json::Value =
            serde_json::from_str(records.next().ok_or_else(nonempty)?).map_err(|_| nonempty())?;
        if records.next().is_some()
            || !header.as_object().is_some_and(|fields| {
                fields
                    .keys()
                    .all(|field| matches!(field.as_str(), "t" | "id" | "name"))
            })
            || header.get("t").and_then(serde_json::Value::as_str) != Some("page")
            || header.get("id").and_then(serde_json::Value::as_str) != Some(page.id.as_str())
        {
            return Err(nonempty());
        }
    }
    Ok(())
}

fn check_empty_wiring(wiring: &Path) -> Result<(), ServiceError> {
    // Check parents individually: following a linked or unreadable parent cannot prove absence.
    let parents = wiring.ancestors().collect::<Vec<_>>();
    let local = wiring.join("local");
    for directory in parents
        .into_iter()
        .rev()
        .chain(std::iter::once(local.as_path()))
    {
        match directory.symlink_metadata() {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            _ => return Err(nonempty()),
        }
    }
    for file in ["local/ydoc.bin", "local/pending.jsonl"] {
        if !wiring
            .join(file)
            .symlink_metadata()
            .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
        {
            return Err(nonempty());
        }
    }
    let generations = wiring.join("generations");
    match generations.symlink_metadata() {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
            if std::fs::read_dir(&generations)
                .map_err(|_| nonempty())?
                .next()
                .is_some()
            {
                return Err(nonempty());
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        _ => return Err(nonempty()),
    }
    Ok(())
}

fn nonempty() -> ServiceError {
    ServiceError::new(
        "conflict",
        "This canvas may contain changes. Reopen it before closing.",
        false,
    )
}

/// The draft `slug`'s wiring folder when it exists as a real folder, never through a link.
fn draft_wiring(grant: &Grant, slug: &str) -> Option<PathBuf> {
    let path = wiring_location(grant, Root::Drafts, slug).ok()?;
    file_io::directory(&path, false).ok()
}

/// Moves the draft's wiring to the saved canvas `saved`. It runs after the content moved, which is the
/// commit point, so a failure only costs the generation records and recovery copy, never the save. A
/// saved wiring folder already named `saved` outlived its canvas; it is renamed aside, never deleted.
fn carry_wiring(grant: &Grant, draft: &str, saved: &str) {
    let Some(source) = draft_wiring(grant, draft) else {
        return;
    };
    let Ok(destination) = saved_wiring_destination(grant, saved) else {
        return;
    };
    let _ = move_wiring(&source, &destination);
}
