use super::*;

#[allow(clippy::too_many_arguments)]
pub async fn start_delete_archived_worktree(
    operations: Arc<dyn Operations>,
    supervisor: Arc<dyn ArchiveSupervisor>,
    events: Arc<dyn EventSink>,
    private: PrivateRoots,
    visible: VisibleRoots,
    thread_id: String,
    store: Arc<Store>,
    user_id: String,
    ptys: Arc<PtyManager>,
) -> Result<OperationSnapshot, ServiceError> {
    if thread_id.is_empty()
        || thread_id.len() > 80
        || !thread_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(safe_error(
            "invalid_archive",
            "This archived work tree could not be deleted.",
            false,
        ));
    }
    let lookup = store.clone();
    let user = user_id.clone();
    let id = thread_id.clone();
    let thread = tokio::task::spawn_blocking(move || lookup.archived_thread(&user, &id))
        .await
        .map_err(|_| db_error())?
        .map_err(|_| db_error())?
        .ok_or_else(|| safe_error("not_found", "The archive no longer exists.", false))?;
    let (snapshot, cancellation) = accept(
        operations.as_ref(),
        OperationKind::RemoveWorktree,
        Some(format!("archive:{user_id}:{thread_id}")),
        "Deleting archived work tree...",
    )?;
    let operation_id = snapshot.id.clone();
    tokio::spawn(async move {
        let result = delete(
            &operations,
            &operation_id,
            supervisor,
            events,
            private,
            visible,
            store,
            user_id,
            thread,
            ptys,
            cancellation,
        )
        .await;
        match result {
            Ok(()) => finish_success(
                operations.as_ref(),
                &operation_id,
                &serde_json::json!({"threadId":thread_id}),
                "Archived work tree deleted.",
            ),
            Err(error) => {
                let state = if error.code == "cancelled" {
                    OperationState::Cancelled
                } else {
                    OperationState::Failed
                };
                finish_failure(operations.as_ref(), &operation_id, state, error);
            }
        }
    });
    Ok(snapshot)
}

#[allow(clippy::too_many_arguments)]
async fn delete(
    operations: &Arc<dyn Operations>,
    operation_id: &str,
    supervisor: Arc<dyn ArchiveSupervisor>,
    events: Arc<dyn EventSink>,
    private: PrivateRoots,
    visible: VisibleRoots,
    store: Arc<Store>,
    user: String,
    thread: Thread,
    ptys: Arc<PtyManager>,
    mut cancellation: OperationCancellation,
) -> Result<(), ServiceError> {
    let _lease = supervisor.admit_thread_archive(&user, &thread.id).await?;
    let data_store = store.clone();
    let data_user = user.clone();
    let data_id = thread.id.clone();
    let (repository, thread, data) = tokio::task::spawn_blocking(move || {
        let current = data_store
            .archived_thread(&data_user, &data_id)?
            .ok_or("archive not found")?;
        let repository = data_store
            .repository(
                &data_user,
                current
                    .repository_id
                    .as_deref()
                    .ok_or("repository missing")?,
            )?
            .ok_or("repository missing")?;
        let data = data_store.archived_deletion_data(&data_user, &data_id)?;
        data_store.purge_archived_thread(&data_user, &data_id, true)?;
        Ok::<_, String>((repository, current, data))
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| {
        safe_error(
            "archive_data_in_use",
            "The archived data could not be safely removed. Another chat may still use it.",
            false,
        )
    })?;
    // Revalidate archived ownership under admission before closing anything.
    // A restore that won the lease must not lose its now-active sessions.
    supervisor
        .close_thread_sessions(user.clone(), thread.id.clone())
        .await?;
    let close_user = user.clone();
    let close_thread = thread.id.clone();
    tokio::task::spawn_blocking(move || {
        crate::pty::operations::lifecycle::close_thread_ptys_for_archive(
            &*events,
            &ptys,
            &close_user,
            &close_thread,
        )
    })
    .await
    .map_err(|_| db_error())??;
    let cleanup_private = private.clone();
    let paths = tokio::task::spawn_blocking(move || {
        super::delete_archive_files::owned_paths(
            &private,
            &visible,
            &repository,
            &thread,
            &data.conversation_ids,
            &data.staging_names,
        )
        .map(|paths| (repository, thread, paths))
    })
    .await
    .map_err(|_| db_error())??;
    tokio::select! {
        biased;
        _ = cancellation.cancelled() => return Err(safe_error("cancelled", "Deletion cancelled.", true)),
        _ = tokio::task::yield_now() => {},
    }
    // Once deletion begins, finish the owned cleanup rather than releasing the
    // gate mid-mutation. Each step is retryable while the archive row remains.
    super::delete_archive_git::remove_refs(
        operations,
        operation_id,
        &store,
        &user,
        &paths.0,
        &paths.1,
    )
    .await?;
    let _ = operations.progress(operation_id, "deleting_files", "Deleting archived files...");
    tokio::task::spawn_blocking(move || {
        finalize_deletion(&store, &user, &paths.1.id, &paths.2, &cleanup_private)
    })
    .await
    .map_err(|_| db_error())??;
    Ok(())
}

pub(super) fn finalize_deletion(
    store: &Store,
    user: &str,
    thread: &str,
    paths: &[PathBuf],
    private: &PrivateRoots,
) -> Result<(), ServiceError> {
    super::delete_archive_files::remove_paths(paths)?;
    store
        .purge_archived_thread_with_cleanup(user, thread, false, |candidates| {
            let blobs = super::delete_archive_files::legacy_blob_paths(private, &candidates)
                .map_err(|_| "unsafe archive attachment".to_owned())?;
            super::delete_archive_files::remove_paths(&blobs)
                .map_err(|_| "archive attachment cleanup failed".to_owned())
        })
        .map_err(|_| db_error())
}
