use std::ffi::OsString;
use std::path::Path;

use crate::operation::policy;
use crate::reliability::ServiceError;

use super::super::*;

/// Write the captured tree into a plain directory containing no `.git`.
///
/// `checkout-index` reads the accepted temporary index and writes files only.
/// It creates no repository, no `.git` file, and no worktree registration, so
/// the exported directory has no constructed pointer back to the source.
///
/// This is input separation, not a sandbox. The harness still runs as the
/// signed-in operating-system user and may reach other paths through its
/// ordinary tool access; what it is not *given* is this repository.
pub async fn export_tree_to_directory(
    worktree: &Path,
    index_path: &Path,
    destination: &Path,
) -> Result<(), ReviewCaptureError> {
    std::fs::create_dir_all(destination).map_err(|_| {
        ReviewCaptureError::Git(ServiceError::new(
            "unavailable",
            "Exec could not prepare this review.",
            true,
        ))
    })?;
    // Git requires the trailing separator: without it the prefix is treated as
    // a filename prefix and every exported file lands beside the directory.
    let mut prefix = destination.as_os_str().to_owned();
    prefix.push(std::path::MAIN_SEPARATOR_STR);
    git_spec(
        worktree,
        vec![
            OsString::from("checkout-index"),
            OsString::from("--all"),
            OsString::from("--force"),
            {
                let mut argument = OsString::from("--prefix=");
                argument.push(&prefix);
                argument
            },
        ],
        Some(index_path),
        policy::REVIEW_CAPTURE,
        GIT_READ_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    Ok(())
}

/// Create or confirm the ref that pins a captured tree for a batch's lifetime.
///
/// Pinning keeps the tree reachable so garbage collection cannot remove the
/// object a running review is describing. Creation is idempotent only when the
/// existing ref already names the same object: the same batch resolving to a
/// different tree means two different submissions are using one identity, which
/// is a conflict rather than something to overwrite.
pub async fn pin_review_tree(
    worktree: &Path,
    ref_name: &str,
    tree_oid: &str,
) -> Result<(), ReviewCaptureError> {
    if let Some(existing) = rev_parse_optional(worktree, ref_name.to_string()).await? {
        return if existing == tree_oid {
            Ok(())
        } else {
            Err(ReviewCaptureError::Unstable)
        };
    }
    git_spec(
        worktree,
        vec!["update-ref".into(), ref_name.into(), tree_oid.into()],
        None,
        policy::REVIEW_CAPTURE,
        GIT_READ_OUTPUT_LIMIT,
    )
    .await
    .map_err(|failure| ReviewCaptureError::Git(failure.error))?;
    Ok(())
}

/// Resolve one ref to the object it names, or `None` when it does not exist.
///
/// Used by cleanup to learn what a partly prepared batch pinned, so a ref can
/// still be deleted with an expected-object comparison rather than blindly.
pub async fn resolve_ref(worktree: &Path, ref_name: &str) -> Result<Option<String>, ServiceError> {
    rev_parse_optional(worktree, ref_name.to_string()).await
}

/// Remove a pin, and only a pin this batch owns.
///
/// The expected-object comparison is the whole point. A blind delete would
/// happily remove a ref that something else had since pointed elsewhere, so
/// cleanup states which object it believes it is removing and Git refuses if
/// that is no longer true.
/// Returns whether Git accepted the delete. A caller retires its cleanup
/// record on that answer, so a refusal must not read as success.
pub async fn unpin_review_tree(worktree: &Path, ref_name: &str, tree_oid: &str) -> bool {
    git_spec(
        worktree,
        vec![
            "update-ref".into(),
            "-d".into(),
            ref_name.into(),
            tree_oid.into(),
        ],
        None,
        policy::REVIEW_CAPTURE,
        GIT_READ_OUTPUT_LIMIT,
    )
    .await
    .is_ok()
}
