//! Bounded artifact catalog and stable-identity lookup across saved and draft roots.
use std::path::Path;

use exec_domain::reliability::ServiceError;

use crate::artifacts::files::{
    content_root, dir_label, directory, not_found, slug, unavailable, wiring_root, ArtifactGrant,
    Root,
};
use crate::artifacts::manifest::{read_manifest, read_versions_required};
use crate::artifacts::model::ArtifactRow;

/// Folders listed per root; a repository with more is almost certainly not hand-curated.
const MAX_LISTED: usize = 1_000;
fn row_for(grant: &ArtifactGrant, parent: &Path, folder: &str, root: Root) -> ArtifactRow {
    let missing = || ArtifactRow {
        artifact_id: None,
        slug: folder.to_owned(),
        title: folder.to_owned(),
        entry: None,
        current_version: 0,
        files: Vec::new(),
        folder: dir_label(root, folder),
        updated_at: None,
        draft: root.is_draft(),
        missing: true,
        kind: Default::default(),
    };
    let Ok(dir) = directory(&parent.join(folder), false) else {
        return missing();
    };
    match read_manifest(&dir) {
        Ok(mut manifest) => {
            // The first write can be committed before the manifest is updated. Unreadable history
            // is uncertainty, never proof that a draft is safe to discard.
            let history = if manifest.current_version == 0 {
                wiring_root(grant, root, folder, false)
                    .and_then(|wiring| read_versions_required(&wiring))
                    .map(|log| log.versions.last().cloned())
            } else {
                Ok(None)
            };
            if let Ok(Some(record)) = &history {
                manifest.current_version = record.number;
                manifest.entry =
                    Some(record.entry.clone()).filter(|entry| record.files.contains(entry));
                manifest.files = record.files.clone();
                manifest.updated_at = record.created_at.clone();
            }
            let missing =
                history.is_err() || (manifest.current_version == 0 && !manifest.files.is_empty());
            ArtifactRow {
                artifact_id: Some(manifest.id),
                slug: folder.to_owned(),
                title: manifest.title,
                entry: manifest.entry,
                current_version: manifest.current_version,
                files: manifest.files,
                folder: dir_label(root, folder),
                updated_at: Some(manifest.updated_at),
                draft: root.is_draft(),
                missing,
                kind: manifest.kind,
            }
        }
        Err(_) => missing(),
    }
}

pub(crate) fn list_artifacts(
    grant: &ArtifactGrant,
    root: Root,
) -> Result<Vec<ArtifactRow>, ServiceError> {
    let Ok(parent) = content_root(grant, root, false) else {
        return Ok(Vec::new());
    };
    let mut folders = Vec::new();
    for entry in std::fs::read_dir(&parent).map_err(|_| unavailable())? {
        let entry = entry.map_err(|_| unavailable())?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if slug(&name).is_err() {
            continue;
        }
        // `DirEntry::file_type` does not follow symlinks, so a linked folder is skipped.
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        folders.push(name);
    }
    folders.sort();
    folders.truncate(MAX_LISTED);
    Ok(folders
        .iter()
        .map(|folder| row_for(grant, &parent, folder, root))
        .collect())
}

/// Metadata without file contents. A version-zero manifest also checks the committed log.
pub(crate) fn artifact_row(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
) -> Result<ArtifactRow, ServiceError> {
    slug(folder)?;
    let parent = content_root(grant, root, false).map_err(|_| not_found())?;
    let row = row_for(grant, &parent, folder, root);
    if row.missing {
        return Err(not_found());
    }
    Ok(row)
}

/// Finds an artifact by its stable id across saved artifacts and drafts.
/// Ids survive publishing, so an agent never needs to know which root an artifact is in.
pub(crate) fn find_artifact(
    grant: &ArtifactGrant,
    artifact_id: &str,
) -> Result<(Root, String), ServiceError> {
    for root in [Root::Saved, Root::Drafts] {
        let found = list_artifacts(grant, root)?
            .into_iter()
            .find(|row| row.artifact_id.as_deref() == Some(artifact_id));
        if let Some(row) = found {
            return Ok((root, row.slug));
        }
    }
    Err(not_found())
}
