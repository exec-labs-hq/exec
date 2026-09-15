use super::archive::ArchiveOperation;
use super::*;

pub(super) async fn run(operation: ArchiveOperation) {
    let ArchiveOperation {
        operations,
        supervisor,
        events,
        store,
        ptys,
        user_id,
        thread,
        repository,
        repository_id,
        archive_ref,
        receipt_path,
        operation_id,
        cancellation,
    } = operation;
    let worktree = PathBuf::from(&thread.worktree_path);
    let mark_store = store.clone();
    let mark_user = user_id.clone();
    let mark_thread = thread.id.clone();
    let marked = tokio::task::spawn_blocking(move || {
        mark_store.mark_thread_archiving(&mark_user, &mark_thread)
    })
    .await;
    if !matches!(marked, Ok(Ok(()))) {
        finish_failure(
            operations.as_ref(),
            &operation_id,
            OperationState::Failed,
            db_error(),
        );
        return;
    }
    // Keep the lease until durable archive settlement so a new execution never
    // races removal of this worktree.
    let _archive_lease = match supervisor.admit_thread_archive(&user_id, &thread.id).await {
        Ok(lease) => lease,
        Err(error) => {
            restore_thread(&store, &user_id, &thread.id).await;
            finish_failure(
                operations.as_ref(),
                &operation_id,
                OperationState::Failed,
                error,
            );
            return;
        }
    };
    let _ = operations.progress(
        &operation_id,
        "stopping_sessions",
        "Stopping active coding sessions…",
    );
    if let Err(error) = supervisor
        .close_thread_sessions(user_id.clone(), thread.id.clone())
        .await
    {
        restore_thread(&store, &user_id, &thread.id).await;
        finish_failure(
            operations.as_ref(),
            &operation_id,
            OperationState::Failed,
            error,
        );
        return;
    }
    if !supervisor
        .release_worktree_reviews(&user_id, &thread.id, &worktree)
        .await
    {
        restore_thread(&store, &user_id, &thread.id).await;
        finish_failure(
            operations.as_ref(),
            &operation_id,
            OperationState::Failed,
            ServiceError::new(
                "worktree_archive_incomplete",
                "This workspace could not be archived. Try again.",
                true,
            ),
        );
        return;
    }
    let close_ptys = tokio::task::spawn_blocking({
        let events = events.clone();
        let user_id = user_id.clone();
        let thread_id = thread.id.clone();
        move || {
            crate::pty::operations::lifecycle::close_thread_ptys_for_archive(
                &*events, &ptys, &user_id, &thread_id,
            )
        }
    })
    .await;
    if !matches!(close_ptys, Ok(Ok(()))) {
        restore_thread(&store, &user_id, &thread.id).await;
        finish_failure(
            operations.as_ref(),
            &operation_id,
            OperationState::Failed,
            ServiceError::internal(),
        );
        return;
    }
    super::archive_finalization::finish(super::archive_finalization::ArchiveFinalization {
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
    })
    .await;
}

async fn restore_thread(store: &Arc<Store>, user_id: &str, thread_id: &str) {
    let store = store.clone();
    let user_id = user_id.to_string();
    let thread_id = thread_id.to_string();
    let _ = tokio::task::spawn_blocking(move || store.restore_thread_active(&user_id, &thread_id))
        .await;
}
