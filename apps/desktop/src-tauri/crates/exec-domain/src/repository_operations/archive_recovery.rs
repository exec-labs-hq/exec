//! Resume an archive whose Git removal finished before durable settlement.

use super::archive::ArchivedThreadResult;
use super::archive_finalization::{restore_thread, ArchiveFinalization};
use super::*;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Receipt {
    pub(super) thread_id: String,
    pub(super) repository_id: String,
    pub(super) branch: String,
    pub(super) worktree_path: String,
    pub(super) archive_ref: String,
    pub(super) archive_commit: String,
    pub(super) archived_at: i64,
}

pub(super) async fn finish_if_removed(
    operation: &ArchiveFinalization,
) -> Result<bool, ServiceError> {
    let worktree = Path::new(&operation.thread.worktree_path);
    match tokio::fs::symlink_metadata(worktree).await {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        _ => {
            return Err(io_error(
                "The work tree folder could not be safely checked.",
            ))
        }
    }
    match tokio::fs::symlink_metadata(worktree.join(".git")).await {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Ok(_) => return Ok(false),
        Err(_) => return Err(io_error("The work tree folder could not be checked.")),
    }
    let path = operation.receipt_path.clone();
    let receipt = tokio::task::spawn_blocking(move || read_receipt(&path))
        .await
        .map_err(|_| db_error())??;
    let Some(receipt) = receipt else {
        return Ok(false);
    };
    if receipt.thread_id != operation.thread.id
        || receipt.repository_id != operation.repository_id
        || receipt.branch != operation.thread.branch
        || receipt.worktree_path != operation.thread.worktree_path
        || receipt.archive_ref != operation.archive_ref
        || !matches!(receipt.archive_commit.len(), 40 | 64)
        || !receipt
            .archive_commit
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(io_error("The saved archive does not match this work tree."));
    }
    let repository = Path::new(&operation.repository.path);
    let refs = git_command(
        &operation.operations,
        &operation.operation_id,
        Some(repository),
        vec![
            "rev-parse".into(),
            "--verify".into(),
            receipt.archive_ref.into(),
        ],
        Some(operation.cancellation.clone()),
        policy::FINITE_GIT,
        "checking_archive",
        "Checking saved changes...",
    )
    .await
    .map_err(|failure| *failure.error)?;
    if refs.stdout_truncated || refs.stdout.trim() != receipt.archive_commit {
        return Err(io_error(
            "The saved archive has changed. Its files were kept.",
        ));
    }
    let worktrees = git_command(
        &operation.operations,
        &operation.operation_id,
        Some(repository),
        vec![
            "worktree".into(),
            "list".into(),
            "--porcelain".into(),
            "-z".into(),
        ],
        Some(operation.cancellation.clone()),
        policy::FINITE_GIT,
        "checking_archive",
        "Checking the work tree...",
    )
    .await
    .map_err(|failure| *failure.error)?;
    if worktrees.stdout_truncated {
        return Err(io_error("The work tree list could not be fully checked."));
    }
    if worktrees.stdout.split('\0').any(|field| {
        field.strip_prefix("worktree ") == Some(operation.thread.worktree_path.as_str())
    }) {
        return Ok(false);
    }
    // The receipt and retained Git ref prove a snapshot was saved and the
    // registration removed. Keep any later leftover files for explicit archive
    // deletion; they may contain data written after the saved snapshot.
    let mut cancellation = operation.cancellation.clone();
    tokio::select! {
        biased;
        _ = cancellation.cancelled() => {
            return Err(safe_error("cancelled", "The operation was cancelled.", false));
        }
        _ = std::future::ready(()) => {}
    }
    // Once the durable writer starts, observe its settlement even if cancelled.
    let store = operation.store.clone();
    let user = operation.user_id.clone();
    let thread = operation.thread.id.clone();
    tokio::task::spawn_blocking(move || {
        store.finish_thread_archive(&user, &thread, &receipt.archive_commit, receipt.archived_at)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?;
    Ok(true)
}

pub(super) fn read_receipt(path: &Path) -> Result<Option<Receipt>, ServiceError> {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => return Err(io_error("The saved archive could not be checked.")),
    };
    if metadata.len() > 16 * 1024 {
        return Err(io_error("The saved archive could not be checked."));
    }
    // Reject links in every component before reading ownership metadata.
    let mut component = PathBuf::new();
    for part in path.components() {
        component.push(part);
        match std::fs::symlink_metadata(&component) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(io_error("The saved archive could not be safely checked."));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(io_error("The saved archive could not be checked.")),
        }
    }
    let bytes =
        std::fs::read(path).map_err(|_| io_error("The saved archive could not be checked."))?;
    if bytes.len() > 16 * 1024 {
        return Err(io_error("The saved archive could not be checked."));
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| io_error("The saved archive could not be checked."))
}

pub(super) async fn settle_manual_retry(operation: &ArchiveFinalization) -> bool {
    match finish_if_removed(operation).await {
        Ok(true) => {
            finish_success(
                operation.operations.as_ref(),
                &operation.operation_id,
                &ArchivedThreadResult {
                    thread_id: operation.thread.id.clone(),
                },
                "Work tree archived. Any leftover files are kept until the archive is deleted.",
            );
            return true;
        }
        Ok(false) => {}
        Err(error) => {
            restore_thread(&operation.store, &operation.user_id, &operation.thread.id).await;
            let state = if error.code == "cancelled" {
                OperationState::Cancelled
            } else {
                OperationState::Failed
            };
            finish_failure(
                operation.operations.as_ref(),
                &operation.operation_id,
                state,
                error,
            );
            return true;
        }
    }
    // Check the saved receipt first. A previously removed folder can still
    // have a snapshot whose ref must remain tracked for permanent deletion.
    match super::archive_missing::finish_if_missing(
        operation.store.clone(),
        operation.user_id.clone(),
        operation.thread.clone(),
        operation.cancellation.clone(),
    )
    .await
    {
        Ok(true) => {
            finish_success(
                operation.operations.as_ref(),
                &operation.operation_id,
                &ArchivedThreadResult { thread_id: operation.thread.id.clone() },
                "Work tree archived. Its folder was already missing; conversation history was kept.",
            );
            return true;
        }
        Ok(false) => {}
        Err(error) => {
            restore_thread(&operation.store, &operation.user_id, &operation.thread.id).await;
            let state = if error.code == "cancelled" {
                OperationState::Cancelled
            } else {
                OperationState::Failed
            };
            finish_failure(
                operation.operations.as_ref(),
                &operation.operation_id,
                state,
                error,
            );
            return true;
        }
    }
    false
}
