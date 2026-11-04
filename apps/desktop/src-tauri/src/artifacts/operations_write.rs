//! Public mutations that mint a version: write, patch, restore. The commit protocol is in `commit.rs`.
use std::collections::BTreeMap;

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::commit::{canonical, State};
use super::files::{
    invalid, read_bytes, validate_rel_path, wiring_root, ArtifactGrant, Root, MAX_FILE_BYTES,
};
use super::manifest::{version_dir, ArtifactVersionRecord};
use super::mutation::MutationTarget;

pub(crate) use super::commit::EditRequest;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FilePatchEdit {
    pub(crate) old_text: String,
    pub(crate) new_text: String,
}

#[cfg(test)]
pub(crate) fn write_artifact_files(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    request: &EditRequest,
) -> Result<ArtifactVersionRecord, ServiceError> {
    grant.require_writable()?;
    write_for_id(grant, root, folder, None, request)
}

pub(crate) fn write_artifact_files_for_id(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    expected_id: &str,
    request: &EditRequest,
) -> Result<ArtifactVersionRecord, ServiceError> {
    grant.require_writable()?;
    write_for_id(grant, root, folder, Some(expected_id), request)
}

fn write_for_id(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    expected_id: Option<&str>,
    request: &EditRequest,
) -> Result<ArtifactVersionRecord, ServiceError> {
    if request.writes.is_empty() && request.deletes.is_empty() {
        return Err(invalid("Provide at least one file to write or delete."));
    }
    MutationTarget::capture(grant, root, folder, expected_id)?.with_lock(|content| {
        let wiring = wiring_root(grant, root, folder, true)?;
        State::load(content.to_path_buf(), wiring)?.commit(request)
    })
}

/// Applies exact-text edits to one file. Each `oldText` must match exactly once, so an edit can
/// never silently land on the wrong occurrence.
#[cfg(test)]
pub(crate) fn patch_artifact_file(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    rel_path: &str,
    edits: &[FilePatchEdit],
    summary: Option<&str>,
) -> Result<ArtifactVersionRecord, ServiceError> {
    grant.require_writable()?;
    patch_for_id(grant, root, folder, None, rel_path, edits, summary)
}

pub(crate) fn patch_artifact_file_for_id(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    expected_id: &str,
    rel_path: &str,
    edits: &[FilePatchEdit],
    summary: Option<&str>,
) -> Result<ArtifactVersionRecord, ServiceError> {
    grant.require_writable()?;
    patch_for_id(
        grant,
        root,
        folder,
        Some(expected_id),
        rel_path,
        edits,
        summary,
    )
}

fn patch_for_id(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    expected_id: Option<&str>,
    rel_path: &str,
    edits: &[FilePatchEdit],
    summary: Option<&str>,
) -> Result<ArtifactVersionRecord, ServiceError> {
    if edits.is_empty() || edits.len() > 64 {
        return Err(invalid("Provide between 1 and 64 edits."));
    }
    let rel = validate_rel_path(rel_path)?;
    MutationTarget::capture(grant, root, folder, expected_id)?.with_lock(|content| {
        let wiring = wiring_root(grant, root, folder, true)?;
        let state = State::load(content.to_path_buf(), wiring)?;
        let mut text = state.read_text(&rel)?;
        for (index, edit) in edits.iter().enumerate() {
            let position = index + 1;
            if edit.old_text.is_empty() {
                return Err(invalid(&format!(
                    "Edit {position}: oldText must not be empty."
                )));
            }
            match text.matches(&edit.old_text).count() {
                1 => text = text.replacen(&edit.old_text, &edit.new_text, 1),
                0 => return Err(invalid(&format!("Edit {position}: oldText was not found in the file."))),
                count => {
                    return Err(invalid(&format!(
                        "Edit {position}: oldText matches {count} places. Include more surrounding text so it matches once."
                    )))
                }
            }
        }
        let writes = BTreeMap::from([(canonical(&rel), text)]);
        state.commit(&EditRequest {
            writes: &writes,
            deletes: &[],
            summary,
            title: None,
        })
    })
}

/// Makes an earlier version the newest one. History is never rewritten: restoring mints a new version.
pub(crate) fn restore_version(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    version_id: &str,
) -> Result<ArtifactVersionRecord, ServiceError> {
    grant.require_writable()?;
    MutationTarget::capture(grant, root, folder, None)?.with_lock(|content| {
        let wiring = wiring_root(grant, root, folder, true)?;
        let state = State::load(content.to_path_buf(), wiring)?;
        let record = state
            .log
            .versions
            .iter()
            .find(|record| record.id == version_id)
            .cloned()
            .ok_or_else(|| invalid("Requested artifact version does not exist."))?;
        let snapshot = version_dir(&state.wiring, &record.id)?;
        let mut writes = BTreeMap::new();
        for name in &record.files {
            let bytes = read_bytes(&snapshot, &validate_rel_path(name)?, MAX_FILE_BYTES)?;
            let text = String::from_utf8(bytes)
                .map_err(|_| invalid("Artifact files must be UTF-8 text."))?;
            writes.insert(name.clone(), text);
        }
        let deletes: Vec<String> = state
            .manifest
            .files
            .iter()
            .filter(|name| !record.files.contains(name))
            .cloned()
            .collect();
        let summary = format!("Restored version {}", record.number);
        state.commit_with_entry(
            &EditRequest {
                writes: &writes,
                deletes: &deletes,
                summary: Some(&summary),
                title: None,
            },
            Some(&record.entry),
        )
    })
}

#[cfg(test)]
#[path = "operations_write_tests.rs"]
mod tests;
