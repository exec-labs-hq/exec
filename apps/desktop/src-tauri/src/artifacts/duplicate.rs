//! Duplicating an artifact: its files become version 1 of a new draft.
//!
//! Going through the normal create and write path means the copy obeys every limit and check a
//! hand-made artifact does. KV state and history belong to the original and are not copied.
use std::collections::BTreeMap;

use exec_domain::reliability::ServiceError;

use super::files::{ArtifactGrant, Root, MAX_ARTIFACT_BYTES};
use super::model::ArtifactRef;
use super::operations::{create_artifact_of_kind, open_artifact, read_files};
use super::operations_lifecycle::discard_draft_for_id;
use super::operations_write::{write_artifact_files_for_id, EditRequest};

/// `read_files` accepts at most this many paths per call.
const READ_BATCH: usize = 16;
const COPY_SUFFIX: &str = " copy";
const MAX_TITLE_CHARS: usize = 256;

fn copy_title(title: &str) -> String {
    let room = MAX_TITLE_CHARS - COPY_SUFFIX.chars().count();
    format!(
        "{}{COPY_SUFFIX}",
        title.chars().take(room).collect::<String>()
    )
}

/// Copies one committed version of `folder` into a new draft and returns the draft.
pub(crate) fn duplicate_artifact(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
) -> Result<ArtifactRef, ServiceError> {
    grant.require_writable()?;
    let source = open_artifact(grant, root, folder, None, None)?;
    let version = source
        .served_version_id
        .as_deref()
        .or(source.active_version_id.as_deref());
    let mut writes = BTreeMap::new();
    let mut budget = MAX_ARTIFACT_BYTES;
    for batch in source.files.chunks(READ_BATCH) {
        for file in read_files(grant, root, folder, version, batch, budget)? {
            budget = budget.saturating_sub(file.content.len());
            writes.insert(file.path, file.content);
        }
    }
    let created =
        create_artifact_of_kind(grant, Root::Drafts, &copy_title(&source.title), source.kind)?;
    if writes.is_empty() {
        return Ok(created);
    }
    let summary = format!("Duplicated from {}", source.title);
    let request = EditRequest {
        writes: &writes,
        deletes: &[],
        summary: Some(&summary),
        title: None,
    };
    if let Err(error) = write_artifact_files_for_id(
        grant,
        Root::Drafts,
        &created.slug,
        &created.artifact_id,
        &request,
    ) {
        // A half-made copy must not linger in the drafts list.
        let _ = discard_draft_for_id(grant, &created.slug, &created.artifact_id);
        return Err(error);
    }
    Ok(created)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::artifacts::operations::{create_artifact, list_artifacts, write_artifact_files};
    use crate::artifacts::page::origin_key;
    use crate::artifacts::test_support::{files, grant};

    fn put(grant: &ArtifactGrant, root: Root, slug: &str, pairs: &[(&str, &str)]) {
        let writes = files(pairs);
        write_artifact_files(
            grant,
            root,
            slug,
            &EditRequest {
                writes: &writes,
                deletes: &[],
                summary: None,
                title: None,
            },
        )
        .unwrap();
    }

    #[test]
    fn a_copy_is_a_new_draft_with_the_same_files_and_none_of_the_state() {
        let (_, grant) = grant("duplicate");
        let source = create_artifact(&grant, Root::Saved, "Flow").unwrap();
        put(
            &grant,
            Root::Saved,
            &source.slug,
            &[("index.html", "<h1>Flow</h1>"), ("styles/app.css", "h1{}")],
        );
        let copy = duplicate_artifact(&grant, Root::Saved, &source.slug).unwrap();
        assert!(copy.draft);
        assert_eq!(copy.title, "Flow copy");
        assert_ne!(copy.artifact_id, source.artifact_id);

        let opened = open_artifact(&grant, Root::Drafts, &copy.slug, None, None).unwrap();
        assert_eq!(opened.files, ["index.html", "styles/app.css"]);
        assert_eq!(opened.current_version, 1);
        assert_eq!(opened.versions[0].summary, ["Duplicated from Flow"]);
        // A new id is a new page origin, so the copy starts with none of the original's web storage.
        assert_ne!(
            origin_key(&grant.worktree, &copy.artifact_id),
            origin_key(&grant.worktree, &source.artifact_id)
        );
        // The original is untouched.
        assert_eq!(
            open_artifact(&grant, Root::Saved, &source.slug, None, None)
                .unwrap()
                .current_version,
            1
        );
    }

    #[test]
    fn an_empty_artifact_copies_to_an_empty_draft_and_titles_stay_within_the_limit() {
        let (_, grant) = grant("duplicate-empty");
        let long = "x".repeat(256);
        let source = create_artifact(&grant, Root::Drafts, &long).unwrap();
        let copy = duplicate_artifact(&grant, Root::Drafts, &source.slug).unwrap();
        assert_eq!(copy.title.chars().count(), 256);
        assert!(copy.title.ends_with(" copy"));
        assert_eq!(
            open_artifact(&grant, Root::Drafts, &copy.slug, None, None)
                .unwrap()
                .current_version,
            0
        );
        assert_eq!(list_artifacts(&grant, Root::Drafts).unwrap().len(), 2);
    }
}
