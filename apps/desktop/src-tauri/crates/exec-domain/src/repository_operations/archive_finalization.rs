use super::archive::{archive_commit, write_archive_receipt, ArchiveReceipt, ArchivedThreadResult};
use super::*;

pub(super) struct ArchiveFinalization {
    pub(super) operations: Arc<dyn Operations>,
    pub(super) store: Arc<Store>,
    pub(super) user_id: String,
    pub(super) thread: Thread,
    pub(super) repository: Repository,
    pub(super) repository_id: String,
    pub(super) archive_ref: String,
    pub(super) receipt_path: PathBuf,
    pub(super) operation_id: String,
    pub(super) cancellation: OperationCancellation,
}

pub(super) async fn finish(operation: ArchiveFinalization) {
    match super::archive_recovery::finish_if_removed(&operation).await {
        Ok(true) => {
            finish_success(
                operation.operations.as_ref(),
                &operation.operation_id,
                &ArchivedThreadResult {
                    thread_id: operation.thread.id,
                },
                "Work tree archived. Any leftover files are kept until the archive is deleted.",
            );
            return;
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
            return;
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
                &ArchivedThreadResult { thread_id: operation.thread.id },
                "Work tree archived. Its folder was already missing; conversation history was kept.",
            );
            return;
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
            return;
        }
    }
    let ArchiveFinalization {
        operations,
        store,
        user_id,
        thread,
        repository,
        repository_id,
        archive_ref,
        receipt_path,
        operation_id,
        cancellation,
    } = operation;
    let repo = PathBuf::from(&repository.path);
    let worktree = PathBuf::from(&thread.worktree_path);
    let commit = match archive_commit(
        &operations,
        &operation_id,
        &worktree,
        cancellation.clone(),
        &thread.id,
    )
    .await
    {
        Ok(commit) => commit,
        Err(failure) => {
            restore_thread(&store, &user_id, &thread.id).await;
            finish_failure(
                operations.as_ref(),
                &operation_id,
                process_terminal(&failure),
                *failure.error,
            );
            return;
        }
    };
    let update_ref = git_command(
        &operations,
        &operation_id,
        Some(&repo),
        vec![
            "update-ref".into(),
            archive_ref.clone().into(),
            commit.clone().into(),
        ],
        Some(cancellation.clone()),
        policy::WORKTREE,
        "archive_ref",
        "Recording archive point…",
    )
    .await;
    if let Err(failure) = update_ref {
        restore_thread(&store, &user_id, &thread.id).await;
        finish_failure(
            operations.as_ref(),
            &operation_id,
            process_terminal(&failure),
            *failure.error,
        );
        return;
    }
    let checkpoint_store = store.clone();
    let checkpoint_user = user_id.clone();
    let checkpoint_thread = thread.id.clone();
    let checkpoint_commit = commit.clone();
    let checkpoint = tokio::task::spawn_blocking(move || {
        checkpoint_store.checkpoint_thread_archive_commit(
            &checkpoint_user,
            &checkpoint_thread,
            &checkpoint_commit,
        )
    })
    .await;
    if !matches!(checkpoint, Ok(Ok(()))) {
        restore_thread(&store, &user_id, &thread.id).await;
        finish_failure(
            operations.as_ref(),
            &operation_id,
            OperationState::Failed,
            db_error(),
        );
        return;
    }
    let archived_at = chrono::Utc::now().timestamp();
    let receipt = ArchiveReceipt {
        thread_id: &thread.id,
        repository_id: &repository_id,
        repository_name: &repository.name,
        branch: &thread.branch,
        worktree_path: &thread.worktree_path,
        archive_ref: &archive_ref,
        archive_commit: &commit,
        archived_at,
    };
    if let Err(error) = write_archive_receipt(&receipt_path, &receipt).await {
        restore_thread(&store, &user_id, &thread.id).await;
        finish_failure(
            operations.as_ref(),
            &operation_id,
            OperationState::Failed,
            error,
        );
        return;
    }
    let remove = git_command(
        &operations,
        &operation_id,
        Some(&repo),
        vec![
            "worktree".into(),
            "remove".into(),
            "--force".into(),
            worktree.as_os_str().to_owned(),
        ],
        Some(cancellation.clone()),
        policy::WORKTREE,
        "archive_worktree",
        "Removing active workspace folder…",
    )
    .await;
    if let Err(failure) = remove {
        restore_thread(&store, &user_id, &thread.id).await;
        finish_failure(
            operations.as_ref(),
            &operation_id,
            process_terminal(&failure),
            *failure.error,
        );
        return;
    }
    let archive_store = store;
    let archive_user = user_id;
    let archive_thread = thread.id.clone();
    let archive_result = tokio::task::spawn_blocking(move || {
        archive_store.finish_thread_archive(&archive_user, &archive_thread, &commit, archived_at)
    })
    .await;
    if !matches!(archive_result, Ok(Ok(()))) {
        finish_failure(
            operations.as_ref(),
            &operation_id,
            OperationState::Failed,
            db_error(),
        );
        return;
    }
    finish_success(
        operations.as_ref(),
        &operation_id,
        &ArchivedThreadResult {
            thread_id: thread.id,
        },
        "Thread workspace archived.",
    );
}

async fn restore_thread(store: &Arc<Store>, user_id: &str, thread_id: &str) {
    let store = store.clone();
    let user_id = user_id.to_string();
    let thread_id = thread_id.to_string();
    let _ = tokio::task::spawn_blocking(move || store.restore_thread_active(&user_id, &thread_id))
        .await;
}
