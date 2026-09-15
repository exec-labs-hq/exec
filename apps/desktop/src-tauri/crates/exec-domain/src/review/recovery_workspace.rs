//! Recovery of an interrupted workspace review from its validated result.

use super::*;

/// Settle one interrupted workspace run from the result it already wrote.
///
/// The pin is what makes this possible: the reviewed tree is still reachable,
/// so the changed-path set the comments must anchor to can be recomputed from
/// the batch's own stored base commit and tree object rather than guessed at.
/// Every other check - tree identity, reviewer identity, the run's allotment -
/// is the same one the live path applies, because a result recovered after a
/// restart must clear exactly the same bar as one accepted a second after it
/// was written.
///
/// Returns whether the run was settled from its own output.
pub(super) async fn recover_workspace_result(
    coordinator: &Arc<ReviewCoordinator>,
    record: &RunRecord,
) -> Option<bool> {
    let batch = coordinator
        .store
        .workspace_review_batch(&record.user_id, &record.batch_id)
        .ok()??;
    let run = batch.runs.iter().find(|run| run.id == record.run_id)?;
    if run.state != "queued" && run.state != "running" {
        return Some(false);
    }
    let worktree = {
        let store = coordinator.store.clone();
        let owner = record.user_id.clone();
        let thread = batch.thread_id.clone();
        tokio::task::spawn_blocking(move || {
            store
                .thread(&owner, &thread)
                .ok()
                .flatten()
                .map(|thread| thread.worktree_path)
        })
        .await
        .ok()??
    };
    let worktree = PathBuf::from(worktree);
    let range = git::review_range(&worktree, &batch.base_commit, &batch.tree_oid)
        .await
        .ok()?;
    let changed_paths: Arc<HashSet<String>> = Arc::new(
        range
            .changes
            .into_iter()
            .map(|change| change.path)
            .collect(),
    );
    let paths = allocate_review_batch_paths(&coordinator.private_roots, &record.batch_id);
    let context = WorkspaceRunContext {
        batch_id: record.batch_id.clone(),
        thread_id: batch.thread_id.clone(),
        user_id: record.user_id.clone(),
        worktree_path: worktree,
        tree_oid: batch.tree_oid.clone(),
        changed_paths,
        paths,
    };
    let reviewer = ReviewerSelection {
        run_id: run.id.clone(),
        harness_id: run.harness_id.clone(),
        model_id: run.model_id.clone(),
    };
    let comments = read_workspace_result(
        &context.paths.run(&reviewer.run_id),
        &context,
        &reviewer,
        run.comment_limit.max(0) as usize,
    )
    .await
    .ok()?;
    settle_workspace_run(coordinator, &context, &reviewer, Ok(comments)).await;
    Some(true)
}
