//! Workspace export release and durable journal retirement.

use super::*;

pub(super) async fn release_workspace_batch_if_idle(
    coordinator: Arc<ReviewCoordinator>,
    context: WorkspaceRunContext,
) -> bool {
    if coordinator.batch_has_live_runs(&context.batch_id) {
        return false;
    }
    let completed = coordinator
        .store
        .workspace_review_batch(&context.user_id, &context.batch_id)
        .ok()
        .flatten()
        .is_some_and(|batch| batch.state == "completed");
    if !completed {
        return false;
    }
    let roots = coordinator.private_roots.clone();
    let cleaned = discard_workspace_batch(
        &coordinator,
        Some(&context.worktree_path),
        &roots,
        &context.batch_id,
        Some(&context.tree_oid),
    )
    .await;
    cleaned
        && coordinator
            .store
            .forget_workspace_review_run_journals(&context.user_id, &context.batch_id)
            .is_ok()
}

/// Retire one run's recovery journal row, if there is nothing left to erase.
///
/// The journal row means "there is still something to finish or clean up here".
/// Removing it after a failed deletion would turn a leaked export, or a ref left
/// in a person's repository, into something nothing remembers.
pub(super) async fn retire_run(coordinator: &Arc<ReviewCoordinator>, record: &RunRecord) {
    let cleaned = match record.scope {
        ReviewScope::Plan => true,
        ReviewScope::Workspace => {
            if coordinator.batch_has_live_runs(&record.batch_id) {
                false
            } else {
                let batch = coordinator
                    .store
                    .workspace_review_batch(&record.user_id, &record.batch_id)
                    .ok()
                    .flatten();
                let worktree = {
                    let store = coordinator.store.clone();
                    let owner = record.user_id.clone();
                    let thread = record.scope_id.clone();
                    tokio::task::spawn_blocking(move || {
                        store
                            .thread(&owner, &thread)
                            .ok()
                            .flatten()
                            .map(|thread| thread.worktree_path)
                    })
                    .await
                    .ok()
                    .flatten()
                };
                match (batch, worktree) {
                    (Some(batch), Some(worktree)) if batch.state == "completed" => {
                        discard_workspace_batch(
                            coordinator,
                            Some(Path::new(&worktree)),
                            &coordinator.private_roots,
                            &record.batch_id,
                            Some(&batch.tree_oid),
                        )
                        .await
                    }
                    _ => false,
                }
            }
        }
    };
    if cleaned {
        let _ = match record.scope {
            ReviewScope::Plan => coordinator.store.forget_review_run(&record.run_id),
            ReviewScope::Workspace => coordinator
                .store
                .forget_workspace_review_run_journals(&record.user_id, &record.batch_id),
        };
    }
}
