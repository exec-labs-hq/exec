//! Release workspace review resources before destructive worktree actions.

use super::*;
/// schema's own foreign keys, so nothing here deletes them.
pub async fn release_worktree_reviews(
    coordinator: Arc<ReviewCoordinator>,
    user_id: &str,
    thread_id: &str,
    worktree_path: &Path,
) -> bool {
    let Ok(batches) = coordinator
        .store
        .workspace_review_batches_for_thread(user_id, thread_id)
    else {
        return false;
    };
    let Ok(cleanups) = coordinator
        .store
        .workspace_review_cleanups_for_thread(user_id, thread_id)
    else {
        return false;
    };
    // Ask first, so a reviewer that can stop cleanly does.
    for (batch_id, _) in &batches {
        coordinator.signal_stop_batch(batch_id, Some(user_id));
    }
    // Then wait for those reviewers to actually let go. Deleting an export
    // while a session is still writing into it races the very thing that is
    // being removed, and closing a session takes as long as it takes.
    let mut owned: HashMap<String, Option<String>> = batches
        .iter()
        .map(|(batch_id, tree_oid)| (batch_id.clone(), Some(tree_oid.clone())))
        .collect();
    for (batch_id, tree_oid) in cleanups {
        owned.entry(batch_id).or_insert(tree_oid);
    }
    let batch_ids: HashSet<String> = owned.keys().cloned().collect();
    let deadline = tokio::time::Instant::now() + WORKTREE_RELEASE_DEADLINE;
    while coordinator
        .live_batch_ids()
        .iter()
        .any(|batch_id| batch_ids.contains(batch_id))
    {
        if tokio::time::Instant::now() >= deadline {
            // A session that will not close cannot block a person from
            // archiving their work forever, but its export must not be removed
            // out from under it either. Reporting failure keeps the archive
            // recoverable rather than half-done.
            return false;
        }
        tokio::time::sleep(WORKTREE_RELEASE_POLL).await;
    }
    // Anything still non-terminal was never driven by this process. Settling it
    // here is what stops an archived worktree from leaving a review that reads
    // as permanently in progress.
    if coordinator
        .store
        .interrupt_workspace_reviews_for_thread(
            user_id,
            thread_id,
            ReviewReason::Interrupted.as_str(),
        )
        .is_err()
    {
        return false;
    }
    let roots = coordinator.private_roots.clone();
    let mut released = true;
    for (batch_id, tree_oid) in owned {
        let cleaned = discard_workspace_batch(
            &coordinator,
            Some(worktree_path),
            &roots,
            &batch_id,
            tree_oid.as_deref(),
        )
        .await;
        if cleaned {
            let retired = coordinator
                .store
                .forget_workspace_review_run_journals(user_id, &batch_id)
                .is_ok();
            released &= retired;
        }
        released &= cleaned;
    }
    released
}
