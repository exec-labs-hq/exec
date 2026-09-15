use std::ffi::OsString;
use std::path::Path;

use crate::operation::policy;
use crate::reliability::ServiceError;

use super::super::*;

/// Stage the entire worktree into one Exec-owned index and name the result.
///
/// `read-tree HEAD` then `add -A` reproduces Git's own view of "everything
/// saved": tracked modifications, staged and unstaged alike, renames,
/// deletions, and untracked files that are not ignored. Reimplementing those
/// rules would mean maintaining a second, worse copy of `.gitignore`.
async fn stage_worktree_into(
    worktree: &Path,
    index_path: &Path,
) -> Result<String, ReviewCaptureError> {
    // A leftover index from an interrupted attempt would be read as a starting
    // point, so the slate is cleared rather than trusted.
    let _ = std::fs::remove_file(index_path);
    if let Some(parent) = index_path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| {
            ReviewCaptureError::Git(ServiceError::new(
                "unavailable",
                "Exec could not prepare this review.",
                true,
            ))
        })?;
    }
    for args in [
        vec!["read-tree".to_string(), "HEAD".to_string()],
        // `-- .` scopes the pathspec to the worktree root, which is also the
        // process's working directory because of `-C` above.
        vec![
            "add".to_string(),
            "-A".to_string(),
            "--".to_string(),
            ".".to_string(),
        ],
    ] {
        git_spec(
            worktree,
            args.into_iter().map(OsString::from).collect(),
            Some(index_path),
            policy::REVIEW_CAPTURE,
            GIT_READ_OUTPUT_LIMIT,
        )
        .await
        .map_err(|failure| {
            if missing_object(&failure) {
                ReviewCaptureError::BaseUnavailable
            } else {
                ReviewCaptureError::Git(failure.error)
            }
        })?;
    }
    let written = git_spec(
        worktree,
        vec![OsString::from("write-tree")],
        Some(index_path),
        policy::REVIEW_CAPTURE,
        GIT_READ_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    Ok(written.stdout.trim().to_string())
}

/// Capture the worktree's saved content as one stable Git tree object.
///
/// Stability is proven, not assumed: HEAD is read before and after, and the
/// whole staging sequence runs twice into two independent indexes. Only a run
/// where both HEAD reads and both tree ids agree is accepted, because a review
/// that describes a moving target produces comments about lines that no longer
/// exist. One retry absorbs an ordinary save landing mid-capture; a second
/// disagreement means something is writing continuously and the person is told.
pub async fn capture_saved_tree(
    worktree: &Path,
    base_branch: &str,
    index_directory: &Path,
) -> Result<CapturedTree, ReviewCaptureError> {
    let base_branch = safe_git_ref(base_branch)?;
    for attempt in 0..2u8 {
        let Some(head_before) = rev_parse_optional(worktree, "HEAD".to_string()).await? else {
            // An unborn repository has no history to compare against, so there
            // is no range for a reviewer to read.
            return Err(ReviewCaptureError::BaseUnavailable);
        };
        let merge_base = match git_output(
            worktree,
            vec!["merge-base".into(), "HEAD".into(), base_branch.into()],
        )
        .await
        {
            Ok(value) => value.trim().to_string(),
            Err(_) => return Err(ReviewCaptureError::BaseUnavailable),
        };

        let first_index = index_directory.join(format!("attempt-{attempt}-a"));
        let second_index = index_directory.join(format!("attempt-{attempt}-b"));
        let Some(tree_oid) =
            stable_tree(worktree, &first_index, &second_index, &head_before).await?
        else {
            continue;
        };
        return Ok(CapturedTree {
            head_commit: head_before,
            tree_oid,
            merge_base,
            index_path: first_index,
        });
    }
    Err(ReviewCaptureError::Unstable)
}

/// Stage the worktree twice into two indexes and accept the result only if both
/// passes, and HEAD either side of them, agree.
///
/// This is the whole stability proof, in one place, because both the capture
/// that a review is built on and the staleness check that decides whether that
/// review is still current have to mean exactly the same thing by "the tree
/// saved right now". Returns `None` when the two passes disagree, which is a
/// worktree being written to rather than an error.
///
/// The first index survives on success: the export reads it, and re-staging to
/// produce it again would reopen the window this function exists to close.
async fn stable_tree(
    worktree: &Path,
    first_index: &Path,
    second_index: &Path,
    head_before: &str,
) -> Result<Option<String>, ReviewCaptureError> {
    let first_tree = stage_worktree_into(worktree, first_index).await?;
    let second_tree = stage_worktree_into(worktree, second_index).await?;
    let head_after = rev_parse_optional(worktree, "HEAD".to_string()).await?;
    // The second index has served its only purpose, which was to disagree.
    let _ = std::fs::remove_file(second_index);
    if first_tree == second_tree && head_after.as_deref() == Some(head_before) {
        return Ok(Some(first_tree));
    }
    let _ = std::fs::remove_file(first_index);
    Ok(None)
}

/// Recompute the current tree id, for comparing a stored review against what is
/// saved now.
///
/// Deliberately the same staging algorithm as [`capture_saved_tree`]. Staleness
/// is exactly "these two tree ids differ", and a cheaper approximation here
/// would make a review look current when it is not.
pub async fn current_saved_tree(
    worktree: &Path,
    index_directory: &Path,
) -> Result<String, ReviewCaptureError> {
    let first_index = index_directory.join("current-a");
    let second_index = index_directory.join("current-b");
    for _ in 0..2u8 {
        let Some(head_before) = rev_parse_optional(worktree, "HEAD".to_string()).await? else {
            return Err(ReviewCaptureError::BaseUnavailable);
        };
        // The same two-pass proof the capture uses. A single pass could name a
        // tree that never existed between two saves, and comparing a review
        // against a tree that was never saved would report it stale - or
        // current - for no reason a person could see.
        if let Some(tree) = stable_tree(worktree, &first_index, &second_index, &head_before).await?
        {
            let _ = std::fs::remove_file(&first_index);
            return Ok(tree);
        }
    }
    let _ = std::fs::remove_file(&first_index);
    let _ = std::fs::remove_file(&second_index);
    Err(ReviewCaptureError::Unstable)
}
