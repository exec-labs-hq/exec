//! Release completed workspace-review exports after restart.

use super::*;

/// Release the export and Git pin of every batch whose reviewers have finished.
///
/// Restart is the only moment a pin created by a process that no longer exists
/// can still be matched to the repository that holds it, because the batch row
/// names the worktree and the tree object. Skipping this is how a person ends
/// up with `refs/exec/reviews/*` entries that nothing remembers creating.
pub(super) async fn release_settled_batches(coordinator: &Arc<ReviewCoordinator>, user_id: &str) {
    let roots = coordinator.private_roots.clone();
    let Ok(batches) = coordinator.store.settled_workspace_review_batches(user_id) else {
        return;
    };
    let live = coordinator.live_batch_ids();
    for (batch_id, worktree_path, tree_oid) in batches {
        if live.contains(&batch_id) {
            continue;
        }
        let cleaned = discard_workspace_batch(
            coordinator,
            Some(Path::new(&worktree_path)),
            &roots,
            &batch_id,
            Some(&tree_oid),
        )
        .await;
        if cleaned {
            let _ = coordinator
                .store
                .forget_workspace_review_run_journals(user_id, &batch_id);
        }
    }
}
