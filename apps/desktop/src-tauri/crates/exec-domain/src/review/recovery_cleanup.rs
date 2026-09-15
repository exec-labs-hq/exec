//! Recovery cleanup for captures left by an earlier process.

use super::*;

pub(super) async fn release_stale_workspace_cleanups(
    coordinator: &Arc<ReviewCoordinator>,
    user_id: &str,
) {
    let roots = coordinator.private_roots.clone();
    let Ok(cleanups) = coordinator
        .store
        .stale_workspace_review_cleanups(user_id, &coordinator.process_epoch)
    else {
        return;
    };
    for cleanup in cleanups {
        let store = coordinator.store.clone();
        let owner = cleanup.user_id.clone();
        let thread_id = cleanup.thread_id.clone();
        let worktree = tokio::task::spawn_blocking(move || {
            store
                .thread(&owner, &thread_id)
                .ok()
                .flatten()
                .map(|thread| thread.worktree_path)
        })
        .await
        .ok()
        .flatten();
        let cleaned = discard_workspace_batch(
            coordinator,
            worktree.as_deref().map(Path::new),
            &roots,
            &cleanup.batch_id,
            cleanup.tree_oid.as_deref(),
        )
        .await;
        if cleaned {
            let _ = coordinator
                .store
                .forget_workspace_review_run_journals(user_id, &cleanup.batch_id);
        }
    }
}
