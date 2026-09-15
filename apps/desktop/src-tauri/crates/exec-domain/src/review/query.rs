//! Durable review projections and source reconstruction for authenticated callers.

use super::*;

pub fn secret_shaped_paths(paths: &[String]) -> Vec<String> {
    secrets::flag(paths.iter().map(String::as_str))
}

pub fn consented_providers(
    coordinator: &ReviewCoordinator,
    user_id: &str,
) -> Result<Vec<String>, ServiceError> {
    coordinator
        .store
        .review_consented_harnesses(user_id, REVIEW_CONSENT_VERSION)
        .map_err(|_| ServiceError::internal())
}

pub fn grant_provider_consent(
    coordinator: &ReviewCoordinator,
    user_id: &str,
    harness_id: &str,
) -> Result<(), ServiceError> {
    if harness_id.trim().is_empty() || harness_id.len() > 128 {
        return Err(invalid_request());
    }
    coordinator
        .store
        .grant_review_consent(user_id, harness_id, REVIEW_CONSENT_VERSION)
        .map_err(|_| ServiceError::internal())
}

pub fn revoke_provider_consent(
    coordinator: &ReviewCoordinator,
    user_id: &str,
) -> Result<(), ServiceError> {
    coordinator
        .store
        .revoke_review_consent(user_id)
        .map_err(|_| ServiceError::internal())
}

pub fn list_workspace_batches(
    coordinator: &ReviewCoordinator,
    user_id: &str,
    thread_id: &str,
) -> Result<Vec<crate::store::reviews::WorkspaceReviewBatch>, ServiceError> {
    coordinator
        .store
        .workspace_review_batches(user_id, thread_id)
        .map_err(|_| ServiceError::internal())
}

pub fn workspace_comments(
    coordinator: &ReviewCoordinator,
    user_id: &str,
    batch_id: &str,
) -> Result<Vec<crate::store::reviews::WorkspaceReviewComment>, ServiceError> {
    coordinator
        .store
        .workspace_review_comments(user_id, batch_id)
        .map_err(|_| ServiceError::internal())
}

/// Compute the saved tree with a unique private index, so concurrent read
/// commands cannot race through one Git index file.
pub async fn current_workspace_tree(
    coordinator: &ReviewCoordinator,
    user_id: String,
    thread_id: String,
) -> Result<Option<String>, ServiceError> {
    let store = coordinator.store.clone();
    let worktree = tokio::task::spawn_blocking(move || {
        store
            .thread(&user_id, &thread_id)
            .ok()
            .flatten()
            .map(|thread| thread.worktree_path)
    })
    .await
    .map_err(|_| ServiceError::internal())?;
    let Some(worktree) = worktree else {
        return Ok(None);
    };
    let indexes =
        capture::scratch_directory(&coordinator.private_roots, &coordinator.process_epoch)
            .join(uuid::Uuid::new_v4().to_string());
    if std::fs::create_dir_all(&indexes).is_err() {
        return Ok(None);
    }
    let tree = git::current_saved_tree(Path::new(&worktree), &indexes).await;
    let _ = std::fs::remove_dir_all(&indexes);
    Ok(tree.ok())
}

/// Reconstruct a finding against its captured tree, never against live source.
pub async fn workspace_finding_view(
    coordinator: &ReviewCoordinator,
    user_id: String,
    batch_id: String,
    comment_id: String,
) -> Result<WorkspaceReviewFindingView, ServiceError> {
    if !bounded_id(&batch_id) || !bounded_workspace_comment_id(&comment_id) {
        return Err(invalid_request());
    }
    let store = coordinator.store.clone();
    let owner = user_id;
    let requested_batch = batch_id;
    let requested_comment = comment_id;
    let (batch, comment, worktree) = tokio::task::spawn_blocking(move || {
        let batch = store
            .workspace_review_batch(&owner, &requested_batch)
            .map_err(|_| ServiceError::internal())?
            .ok_or_else(invalid_request)?;
        let comment = store
            .workspace_review_comments(&owner, &requested_batch)
            .map_err(|_| ServiceError::internal())?
            .into_iter()
            .find(|comment| comment.id == requested_comment)
            .ok_or_else(invalid_request)?;
        let worktree = store
            .thread(&owner, &batch.thread_id)
            .map_err(|_| ServiceError::internal())?
            .ok_or_else(invalid_request)?
            .worktree_path;
        Ok::<_, ServiceError>((batch, comment, PathBuf::from(worktree)))
    })
    .await
    .map_err(|_| ServiceError::internal())??;

    let indexes =
        capture::scratch_directory(&coordinator.private_roots, &coordinator.process_epoch)
            .join(uuid::Uuid::new_v4().to_string());
    if std::fs::create_dir_all(&indexes).is_err() {
        return Ok(WorkspaceReviewFindingView::Unavailable {
            current_tree_oid: None,
        });
    }
    let current_tree_oid = git::current_saved_tree(&worktree, &indexes).await.ok();
    let _ = std::fs::remove_dir_all(&indexes);

    let Some(path) = comment.path else {
        return Ok(WorkspaceReviewFindingView::Unavailable { current_tree_oid });
    };
    let diff = git::review_file_diff(&worktree, &batch.base_commit, &batch.tree_oid, &path)
        .await
        .ok()
        .flatten();
    let Some(diff) = diff else {
        return Ok(WorkspaceReviewFindingView::Unavailable { current_tree_oid });
    };
    Ok(WorkspaceReviewFindingView::Diff {
        language: crate::fs::language_for_path(Path::new(&diff.change.path)).to_string(),
        change: diff.change,
        original: diff.original,
        modified: diff.modified,
        current_tree_oid,
    })
}

pub fn operation_status(
    coordinator: &ReviewCoordinator,
    user_id: &str,
    operation_id: &str,
) -> Result<Option<ReviewOperationStatus>, ServiceError> {
    let record = coordinator
        .store
        .review_admission(operation_id, user_id)
        .map_err(|_| ServiceError::internal())?;
    Ok(record.map(|record| ReviewOperationStatus {
        operation_id: record.operation_id,
        batch_id: record.requested_batch_id,
        phase: record.phase.as_str().to_string(),
        settled: record.phase.is_terminal(),
        reason_code: record.reason_code,
    }))
}
