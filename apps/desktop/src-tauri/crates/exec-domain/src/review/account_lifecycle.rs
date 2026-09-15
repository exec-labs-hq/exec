//! Review lifecycle entry points owned by account and repository boundaries.

use super::*;

/// command that signs a person in is never held behind disk or service work.
pub fn reconcile_for_user(coordinator: Arc<ReviewCoordinator>, user_id: &str) {
    let user_id = user_id.to_owned();
    tokio::spawn(async move {
        reconcile(coordinator, user_id).await;
    });
}

/// Release every workspace review a repository owns, before it is unregistered.
///
/// The same obligation archiving a worktree has, for every worktree at once:
/// stop the reviewers, settle their runs, erase the exported source, and unpin
/// the captured trees while the repository is still reachable. Afterwards
/// nothing can name those refs, and they would stay in the person's repository
/// for good.
pub async fn release_repository_reviews(
    coordinator: Arc<ReviewCoordinator>,
    user_id: &str,
    repository_id: &str,
) -> bool {
    let Ok(worktrees) = coordinator
        .store
        .workspace_review_worktrees_for_repository(user_id, repository_id)
    else {
        return false;
    };
    let mut released = true;
    for (thread_id, worktree_path) in worktrees {
        released &= release_worktree_reviews(
            coordinator.clone(),
            user_id,
            &thread_id,
            Path::new(&worktree_path),
        )
        .await;
    }
    released
}

/// Stop every review one account still has running.
///
/// Called when that account signs out. A review outlives the surface that
/// started it, which is the point - but it must not outlive the account that
/// asked for it, and the next person to use this machine must not inherit a
/// provider turn they did not request.
///
/// Live runs are asked to stop and settle themselves, which is the clean path.
/// Anything this process is not driving - a run queued behind session admission
/// when the person signed out - is settled durably instead, because nothing else
/// is going to.
pub fn stop_reviews_for_user(coordinator: Arc<ReviewCoordinator>, user_id: &str) {
    // Immediately, on this thread: signalling is a non-blocking handoff, and
    // waiting for the durable half would hold the sign-out command.
    coordinator.signal_stop_matching(|entry| entry.user_id == user_id);
    // A submission still being prepared has no runs to stop yet. Answering its
    // admission is what stops it: both workers check before they start a
    // reviewer, so nothing begins for an account that has signed out.
    if let Ok(pending) = coordinator.store.unsettled_review_admissions(user_id) {
        for record in pending {
            let _ = coordinator.store.settle_review_admission(
                &record.operation_id,
                false,
                Some(ReviewReason::Stopped.as_str()),
            );
        }
    }
    let user_id = user_id.to_owned();
    tokio::spawn(async move {
        stop_runs(&coordinator, &user_id, |_| true).await;
    });
}
