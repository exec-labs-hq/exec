//! Creating, listing, locating, and reading artifacts. Nothing here writes outside `create_artifact`.
use exec_domain::manifests::artifact::ArtifactKind;
use exec_domain::reliability::ServiceError;

use super::files::{
    content_dir, content_root, dir_label, directory, invalid, next_available_slug, not_found,
    read_bytes, title, validate_rel_path, wiring_root, ArtifactGrant, Root, MAX_FILE_BYTES,
};
use super::lock::with_lock;
use super::manifest::{
    new_artifact_id, now_rfc3339, read_manifest, read_versions, write_manifest, write_versions,
    ArtifactManifest,
};
use super::model::{ArtifactFile, ArtifactOpenSnapshot, ArtifactRef};

#[path = "catalog.rs"]
mod catalog;
pub(crate) use catalog::{artifact_row, find_artifact, list_artifacts};

pub(crate) use super::operations_lifecycle::{
    discard_draft, discard_empty_draft, publish_draft, rename_artifact,
};
#[cfg(test)]
pub(crate) use super::operations_write::{patch_artifact_file, write_artifact_files};
pub(crate) use super::operations_write::{restore_version, FilePatchEdit};
pub(crate) use super::operations_write::{write_artifact_files_for_id, EditRequest};

/// Bytes an agent may read in one call, so a tool result cannot flood its context.
pub(crate) const MAX_AGENT_READ_BYTES: usize = 256 * 1024;

pub(crate) fn create_artifact(
    grant: &ArtifactGrant,
    root: Root,
    raw_title: &str,
) -> Result<ArtifactRef, ServiceError> {
    create_artifact_of_kind(grant, root, raw_title, ArtifactKind::Artifact)
}

pub(crate) fn create_artifact_of_kind(
    grant: &ArtifactGrant,
    root: Root,
    raw_title: &str,
    kind: ArtifactKind,
) -> Result<ArtifactRef, ServiceError> {
    grant.require_writable()?;
    let clean_title = title(raw_title)?.to_owned();
    let content_parent = content_root(grant, root, true)?;
    // Slug allocation is check-then-create; serialize it so two creations cannot share a folder.
    with_lock(&content_parent, || {
        let folder = next_available_slug(grant, root, &clean_title)?;
        let content = directory(&content_parent.join(&folder), true)?;
        let wiring = wiring_root(grant, root, &folder, true)?;
        let now = now_rfc3339();
        let manifest = ArtifactManifest {
            schema: 1,
            id: new_artifact_id(),
            title: clean_title.clone(),
            slug: folder.clone(),
            entry: None,
            created_at: now.clone(),
            updated_at: now.clone(),
            current_version: 0,
            files: Vec::new(),
            kind,
            origin_conversation_id: None,
            origin_turn_id: None,
        };
        write_manifest(&content, &manifest)?;
        write_versions(&wiring, &Default::default())?;
        Ok(ArtifactRef {
            artifact_id: manifest.id,
            folder: dir_label(root, &folder),
            slug: folder,
            title: clean_title,
            draft: root.is_draft(),
            updated_at: now,
        })
    })
}

/// The folder that holds the bytes of one view of an artifact: the live content, or an immutable version.
pub(crate) fn source_dir(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    version_id: Option<&str>,
) -> Result<std::path::PathBuf, ServiceError> {
    let Some(version_id) = version_id else {
        return content_dir(grant, root, folder);
    };
    let wiring = wiring_root(grant, root, folder, false).map_err(|_| not_found())?;
    super::manifest::version_dir(&wiring, version_id)
        .map_err(|_| invalid("Requested artifact version does not exist."))
}

/// Opens an artifact for display. Read-only: no directory, ignore rule, or file is created.
pub(crate) fn open_artifact(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    expected_id: Option<&str>,
    requested_version: Option<&str>,
) -> Result<ArtifactOpenSnapshot, ServiceError> {
    let content = content_dir(grant, root, folder)?;
    with_lock(&content, || {
        let manifest = read_manifest(&content)?;
        if expected_id.is_some_and(|expected| manifest.id != expected) {
            return Err(not_found());
        }
        let wiring = wiring_root(grant, root, folder, false).ok();
        // History is a convenience for display: a damaged file must not stop the artifact opening.
        let log = wiring
            .as_deref()
            .and_then(|dir| read_versions(dir).ok())
            .unwrap_or_default();

        let latest = log.versions.last();
        // A crash between recording a version and updating the manifest leaves the live files
        // behind the log. The recorded version is complete, so show it rather than a half state.
        let ahead = latest.filter(|record| record.number > manifest.current_version);
        let wanted = requested_version
            .filter(|id| !id.trim().is_empty())
            .or(ahead.map(|record| record.id.as_str()));
        let chosen = match wanted {
            Some(id) => Some(
                log.versions
                    .iter()
                    .find(|record| record.id == id)
                    .ok_or_else(|| invalid("Requested artifact version does not exist."))?,
            ),
            None => None,
        };
        let (entry, files) = match chosen {
            Some(record) => (Some(record.entry.clone()), record.files.clone()),
            None => (manifest.entry.clone(), manifest.files.clone()),
        };
        Ok(ArtifactOpenSnapshot {
            artifact_id: manifest.id,
            slug: folder.to_owned(),
            title: manifest.title,
            draft: root.is_draft(),
            folder: dir_label(root, folder),
            entry: entry.filter(|name| files.contains(name)),
            current_version: manifest
                .current_version
                .max(latest.map_or(0, |record| record.number)),
            active_version_id: chosen.or(latest).map(|record| record.id.clone()),
            served_version_id: chosen.map(|record| record.id.clone()),
            versions: log.versions.clone(),
            files,
            updated_at: manifest.updated_at,
            kind: manifest.kind,
        })
    })
}

/// Reads the requested files from one view of an artifact, refusing to return more than `budget` bytes.
pub(crate) fn read_files(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    version_id: Option<&str>,
    paths: &[String],
    budget: usize,
) -> Result<Vec<ArtifactFile>, ServiceError> {
    if paths.is_empty() || paths.len() > 16 {
        return Err(invalid("Request between 1 and 16 file paths."));
    }
    let dir = source_dir(grant, root, folder, version_id)?;
    let mut remaining = budget;
    let mut files = Vec::with_capacity(paths.len());
    for path in paths {
        let rel = validate_rel_path(path)?;
        let bytes = read_bytes(&dir, &rel, MAX_FILE_BYTES.min(remaining))
            .map_err(|_| invalid("A requested file is missing or too large to read here. Request fewer or smaller files."))?;
        remaining -= bytes.len();
        let content =
            String::from_utf8(bytes).map_err(|_| invalid("Artifact files must be UTF-8 text."))?;
        files.push(ArtifactFile {
            path: rel.to_string_lossy().replace('\\', "/"),
            content,
        });
    }
    Ok(files)
}

#[cfg(test)]
#[path = "operations_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "operations_view_only_tests.rs"]
mod view_only_tests;
