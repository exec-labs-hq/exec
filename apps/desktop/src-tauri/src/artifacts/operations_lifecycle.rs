//! Rename, and draft publish and discard.
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::files::{
    content_root, dir_label, directory, invalid, next_available_slug, slug, title, wiring_root,
    ArtifactGrant, Root,
};
use super::lock::with_lock;
use super::manifest::{
    now_rfc3339, read_manifest, read_versions, read_versions_required, write_manifest,
};
use super::model::ArtifactRef;
use super::mutation::MutationTarget;
use super::transfer::{move_tree, remove_tree};

pub(crate) fn rename_artifact(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    new_title: &str,
) -> Result<ArtifactRef, ServiceError> {
    grant.require_writable()?;
    let clean_title = title(new_title)?.to_owned();
    MutationTarget::capture(grant, root, folder, None)?.with_lock(|content| {
        let mut manifest = read_manifest(content)?;
        manifest.title = clean_title;
        manifest.updated_at = now_rfc3339();
        write_manifest(content, &manifest)?;
        Ok(ArtifactRef {
            artifact_id: manifest.id,
            slug: folder.to_owned(),
            title: manifest.title,
            draft: root.is_draft(),
            folder: dir_label(root, folder),
            updated_at: manifest.updated_at,
        })
    })
}

/// Moves a draft into the worktree's `artifacts/` folder, keeping its id, versions, and KV.
/// Runtime errors attempt rollback. A process crash between moving content and wiring can
/// leave the content saved while its history remains at the draft root.
pub(crate) fn publish_draft(
    grant: &ArtifactGrant,
    draft_slug: &str,
    desired_title: Option<&str>,
) -> Result<ArtifactRef, ServiceError> {
    grant.require_writable()?;
    let target = MutationTarget::capture(grant, Root::Drafts, draft_slug, None)?;
    let saved_parent = content_root(grant, Root::Saved, true)?;
    // Lock order is always saved parent then draft, and no other path takes both.
    with_lock(&saved_parent, || {
        target.with_lock(|draft_content| {
            let mut manifest = read_manifest(draft_content)?;
            let draft_wiring = wiring_root(grant, Root::Drafts, draft_slug, false).ok();
            if manifest.current_version == 0 {
                let wiring = draft_wiring
                    .as_deref()
                    .ok_or_else(super::files::unavailable)?;
                if read_versions(wiring)?.versions.is_empty() {
                    return Err(invalid("Add content before saving this artifact."));
                }
            }
            if let Some(raw) = desired_title {
                manifest.title = title(raw)?.to_owned();
            }
            let saved_slug = next_available_slug(grant, Root::Saved, &manifest.title)?;
            let saved_content = saved_parent.join(&saved_slug);

            let moved = move_into_worktree(
                grant,
                draft_content,
                &saved_content,
                draft_wiring.as_deref(),
                &saved_slug,
            )
            .and_then(|saved_wiring| {
                manifest.slug = saved_slug.clone();
                manifest.updated_at = now_rfc3339();
                write_manifest(&saved_content, &manifest).inspect_err(|_| {
                    rollback(
                        draft_content,
                        &saved_content,
                        draft_wiring.as_deref(),
                        saved_wiring.as_deref(),
                    );
                })
            });
            moved?;
            Ok(ArtifactRef {
                artifact_id: manifest.id,
                folder: dir_label(Root::Saved, &saved_slug),
                slug: saved_slug,
                title: manifest.title,
                draft: false,
                updated_at: manifest.updated_at,
            })
        })
    })
}

/// Moves content, then wiring. If the wiring move fails the content move is undone.
fn move_into_worktree(
    grant: &ArtifactGrant,
    draft_content: &Path,
    saved_content: &Path,
    draft_wiring: Option<&Path>,
    saved_slug: &str,
) -> Result<Option<PathBuf>, ServiceError> {
    move_tree(draft_content, saved_content)?;
    let Some(from) = draft_wiring else {
        return Ok(None);
    };
    let moved = (|| {
        // Creating the saved wiring also installs the `.gitignore` rules; its empty folders make room for the move.
        let to = wiring_root(grant, Root::Saved, saved_slug, true)?;
        remove_tree(&to)?;
        move_tree(from, &to)?;
        Ok::<_, ServiceError>(to)
    })();
    match moved {
        Ok(to) => Ok(Some(to)),
        Err(error) => {
            rollback(draft_content, saved_content, None, None);
            Err(error)
        }
    }
}

/// Best-effort undo of a publish: moves whatever arrived in the worktree back to the draft root.
fn rollback(
    draft_content: &Path,
    saved_content: &Path,
    draft_wiring: Option<&Path>,
    saved_wiring: Option<&Path>,
) {
    if let (Some(from), Some(to)) = (saved_wiring, draft_wiring) {
        if !to.exists() && from.exists() {
            let _ = move_tree(from, to);
        }
    }
    if !draft_content.exists() && saved_content.exists() {
        let _ = move_tree(saved_content, draft_content);
    }
}

pub(crate) fn discard_draft(grant: &ArtifactGrant, draft_slug: &str) -> Result<(), ServiceError> {
    grant.require_writable()?;
    discard(grant, draft_slug, false, None)
}

pub(crate) fn discard_draft_for_id(
    grant: &ArtifactGrant,
    draft_slug: &str,
    expected_id: &str,
) -> Result<(), ServiceError> {
    grant.require_writable()?;
    discard(grant, draft_slug, false, Some(expected_id))
}

/// A dialog's earlier empty classification is only a hint; recheck it at deletion.
pub(crate) fn discard_empty_draft(
    grant: &ArtifactGrant,
    draft_slug: &str,
) -> Result<(), ServiceError> {
    grant.require_writable()?;
    discard(grant, draft_slug, true, None)
}

fn discard(
    grant: &ArtifactGrant,
    draft_slug: &str,
    only_if_empty: bool,
    expected_id: Option<&str>,
) -> Result<(), ServiceError> {
    slug(draft_slug)?;
    let parent = match content_root(grant, Root::Drafts, false) {
        Ok(parent) => parent,
        Err(error) => return if only_if_empty { Err(error) } else { Ok(()) },
    };
    let dir = parent.join(draft_slug);
    // Only a plain folder is removed: a missing path or a symlink is not ours to delete.
    match directory(&dir, false) {
        Ok(_) => (),
        Err(error) => return if only_if_empty { Err(error) } else { Ok(()) },
    };
    MutationTarget::capture(grant, Root::Drafts, draft_slug, expected_id)?.with_lock(|dir| {
        if only_if_empty {
            let manifest = read_manifest(dir)?;
            let content_exists = manifest.current_version > 0 || !manifest.files.is_empty();
            if content_exists
                || !read_versions_required(&wiring_root(grant, Root::Drafts, draft_slug, false)?)?
                    .versions
                    .is_empty()
            {
                return Err(invalid(
                    "This artifact now has content. Keep it as a draft or save it.",
                ));
            }
        }
        remove_tree(dir)?;
        if let Ok(wiring) = wiring_root(grant, Root::Drafts, draft_slug, false) {
            remove_tree(&wiring)?;
        }
        Ok(())
    })
}

#[cfg(test)]
#[path = "discard_tests.rs"]
mod discard_tests;
