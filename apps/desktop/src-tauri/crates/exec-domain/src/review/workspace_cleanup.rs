//! Workspace-admission settlement and captured-tree cleanup.

use super::*;

/// Answer a workspace admission exactly once and tell the surface.
/// Returns whether this call was the one that answered it. A `false` means
/// something else already did - a sign out, or recovery after a restart - and
/// the caller must not start reviewers for a submission that is over.
pub(super) fn settle_workspace_admission(
    coordinator: &Arc<ReviewCoordinator>,
    operation_id: &str,
    request: &WorkspaceAdmissionRequest,
    refusal: Option<capture::CaptureRefusal>,
) -> bool {
    let answered = coordinator
        .store
        .settle_review_admission(
            operation_id,
            refusal.is_none(),
            refusal.map(|refusal| refusal.reason_code()),
        )
        .unwrap_or(false);
    emit_review(
        coordinator.events.as_ref(),
        ReviewChanged {
            scope: "workspace",
            scope_id: request.thread_id.clone(),
            batch_id: request.batch_id.clone(),
            run_id: None,
            phase: if refusal.is_none() {
                "admitted"
            } else {
                "failed"
            },
        },
    );
    answered
}

/// Remove one captured workspace batch and then retire its durable cleanup
/// obligation. The order is intentional: a database failure after deletion is
/// harmlessly retryable, while deleting the obligation first would make a
/// failed unpin or directory removal permanent.
pub(super) async fn discard_workspace_batch(
    coordinator: &Arc<ReviewCoordinator>,
    worktree: Option<&Path>,
    roots: &PrivateRoots,
    batch_id: &str,
    tree_oid: Option<&str>,
) -> bool {
    if !capture::discard_workspace_review(worktree, roots, batch_id, tree_oid).await {
        return false;
    }
    coordinator
        .store
        .forget_workspace_review_cleanup(batch_id)
        .is_ok()
}

/// Divide the batch ceiling across reviewers, deterministically.
///
/// The same allocation the plans service performs for plan review: the earliest
/// reviewers absorb the remainder, producing 200, then 100 and 100, then 67, 67,
/// and 66. Workspace review has no service to ask, so it computes the same
/// answer rather than inventing a different one.
pub(super) fn allocate_comment_limits(reviewer_count: usize) -> Vec<usize> {
    let count = reviewer_count.clamp(1, MAX_REVIEWERS);
    let (base, remainder) = (MAX_BATCH_COMMENTS / count, MAX_BATCH_COMMENTS % count);
    (0..count)
        .map(|index| base + usize::from(index < remainder))
        .collect()
}
