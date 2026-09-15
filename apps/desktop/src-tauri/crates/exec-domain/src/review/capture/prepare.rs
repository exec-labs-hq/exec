//! Internal component of workspace-review input capture.

use crate::git;
use crate::paths::allocate_review_batch_paths;

use super::{
    budget, clone_directory, enforce_input_budgets, reclaim_space, review_ref_name,
    run_source_directory, verify_symlinks, write_read_only, CaptureRefusal,
    PreparedWorkspaceReview, ReviewInputChange, ReviewInputMetadata, WorkspaceReviewCaptureRequest,
    METADATA_FILE, PATCH_FILE, PREVIOUS_FINDINGS_FILE, SOURCE_DIRECTORY,
};

/// Capture, bound, pin, and export one workspace review input.
///
/// Returns only when every reviewer has its own complete, independent directory.
/// The caller owns cleanup on refusal. It records that obligation before calling
/// this function, which is the only ordering that survives a process exit after
/// Git pins a tree but before capture can report its tree object. The callback
/// records the exact tree object before the pin is created.
pub async fn prepare_workspace_review<F>(
    request: WorkspaceReviewCaptureRequest<'_>,
    record_tree_for_cleanup: F,
) -> Result<PreparedWorkspaceReview, CaptureRefusal>
where
    F: Fn(&str) -> Result<(), CaptureRefusal>,
{
    let WorkspaceReviewCaptureRequest {
        worktree,
        base_branch,
        roots,
        batch_id,
        run_ids,
        live_batches,
        previous,
    } = request;
    let paths = allocate_review_batch_paths(roots, batch_id);
    std::fs::create_dir_all(&paths.indexes).map_err(|_| CaptureRefusal::Failed)?;

    let captured = git::capture_saved_tree(worktree, base_branch, &paths.indexes).await?;
    // The cleanup journal must contain the expected object before this tree is
    // pinned. If the process exits after pinning, recovery can then prove it
    // owns the ref it removes instead of trusting its current value.
    record_tree_for_cleanup(&captured.tree_oid)?;
    let range = git::review_range(worktree, &captured.merge_base, &captured.tree_oid).await?;
    if range.touches_submodule {
        return Err(CaptureRefusal::UnsupportedSubmodule);
    }
    let entries = git::tree_entries(worktree, &captured.tree_oid).await?;
    let batch_bytes = enforce_input_budgets(&entries, range.changes.len(), run_ids.len() as u64)?;
    reclaim_space(&roots.review_cache, live_batches, batch_bytes)?;

    // Pin before exporting. The export takes real time, and an unpinned tree is
    // one garbage collection away from being unreadable half way through it.
    git::pin_review_tree(worktree, &review_ref_name(batch_id), &captured.tree_oid).await?;

    let patch = git::review_patch(worktree, &captured.merge_base, &captured.tree_oid).await?;
    if patch.len() > budget::PATCH_BYTES {
        return Err(CaptureRefusal::InputTooLarge);
    }
    let metadata = ReviewInputMetadata {
        schema_version: 1,
        tree_oid: captured.tree_oid.clone(),
        base_commit: captured.merge_base.clone(),
        changed_file_count: range.changes.len(),
        source_directory: SOURCE_DIRECTORY,
        patch_file: PATCH_FILE,
        changes: range
            .changes
            .iter()
            .map(|change| ReviewInputChange {
                path: change.path.clone(),
                status: change.status.to_string(),
                additions: change.additions,
                deletions: change.deletions,
            })
            .collect(),
    };
    let metadata = serde_json::to_vec_pretty(&metadata).map_err(|_| CaptureRefusal::Failed)?;
    // Serialized once for every reviewer, like the metadata: each reviewer must
    // see the same previous review, or their answers cannot be compared.
    let previous = match previous {
        Some(previous) if !previous.findings.is_empty() => {
            Some(serde_json::to_vec_pretty(previous).map_err(|_| CaptureRefusal::Failed)?)
        }
        _ => None,
    };

    let Some((first_run, rest)) = run_ids.split_first() else {
        return Err(CaptureRefusal::Failed);
    };
    let first_source = run_source_directory(&paths, first_run);
    git::export_tree_to_directory(worktree, &captured.index_path, &first_source).await?;
    // Before the export is copied anywhere, so an unsafe link is never
    // multiplied across reviewers.
    verify_symlinks(&first_source, &entries)?;

    for run_id in rest {
        clone_directory(&first_source, &run_source_directory(&paths, run_id)).await?;
    }
    for run_id in run_ids {
        let run_directory = paths.run(run_id);
        write_read_only(&run_directory.join(PATCH_FILE), patch.as_bytes())?;
        write_read_only(&run_directory.join(METADATA_FILE), &metadata)?;
        if let Some(previous) = previous.as_deref() {
            write_read_only(&run_directory.join(PREVIOUS_FINDINGS_FILE), previous)?;
        }
    }

    // The accepted index has served its purpose. Keeping it would leave a file
    // that names every captured path long after the review that needed it.
    let _ = std::fs::remove_dir_all(&paths.indexes);

    Ok(PreparedWorkspaceReview {
        tree_oid: captured.tree_oid,
        head_commit: captured.head_commit,
        base_commit: captured.merge_base,
        changed_file_count: range.changes.len(),
        changed_paths: range
            .changes
            .into_iter()
            .map(|change| change.path)
            .collect(),
        paths,
    })
}
