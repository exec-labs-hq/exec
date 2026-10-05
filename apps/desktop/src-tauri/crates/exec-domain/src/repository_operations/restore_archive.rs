use super::*;

#[allow(clippy::too_many_arguments)]
pub async fn start_restore_archived_worktree(
    operations: Arc<dyn Operations>,
    supervisor: Arc<dyn ArchiveSupervisor>,
    visible: VisibleRoots,
    private: PrivateRoots,
    thread_id: String,
    store: Arc<Store>,
    user: String,
) -> Result<OperationSnapshot, ServiceError> {
    let lookup = store.clone();
    let owner = user.clone();
    let id = thread_id.clone();
    let thread = tokio::task::spawn_blocking(move || lookup.archived_thread(&owner, &id))
        .await
        .map_err(|_| db_error())?
        .map_err(|_| db_error())?
        .ok_or_else(|| safe_error("not_found", "The archive no longer exists.", false))?;
    let (snapshot, cancellation) = accept(
        operations.as_ref(),
        OperationKind::CreateWorktree,
        Some(format!("archive:{user}:{thread_id}")),
        "Restoring work tree...",
    )?;
    let operation_id = snapshot.id.clone();
    tokio::spawn(async move {
        let result = async {
            let _lease = supervisor.admit_thread_archive(&user, &thread.id).await?;
            // Recheck under admission: a concurrent deletion may have settled.
            let lookup = store.clone();
            let owner = user.clone();
            let id = thread.id.clone();
            let (mut current, repository) = tokio::task::spawn_blocking(move || {
                let current = lookup
                    .archived_thread(&owner, &id)?
                    .ok_or("archive not found")?;
                let repository = lookup
                    .repository(
                        &owner,
                        current
                            .repository_id
                            .as_deref()
                            .ok_or("repository missing")?,
                    )?
                    .ok_or("repository missing")?;
                Ok::<_, String>((current, repository))
            })
            .await
            .map_err(|_| db_error())?
            .map_err(|_| db_error())?;
            if current.worktree_path.is_empty() {
                let metadata = private.clone();
                let saved = current.clone();
                let project = repository.clone();
                current.worktree_path = tokio::task::spawn_blocking(move || {
                    super::restore_archive_paths::receipt_path(&metadata, &project, &saved)
                })
                .await
                .map_err(|_| db_error())??;
                super::restore_archive_git::validate_path(
                    &visible.worktrees,
                    Path::new(&current.worktree_path),
                    &current.id,
                )
                .await?;
                let checkpoint = store.clone();
                let owner = user.clone();
                let saved = current.clone();
                tokio::task::spawn_blocking(move || {
                    checkpoint.checkpoint_archived_worktree_path(
                        &owner,
                        &saved.id,
                        saved.archive_commit.as_deref().ok_or("snapshot missing")?,
                        &saved.worktree_path,
                    )
                })
                .await
                .map_err(|_| db_error())?
                .map_err(|_| db_error())?;
            }
            super::restore_archive_git::restore(
                &operations,
                &operation_id,
                &visible,
                &private,
                &repository,
                &current,
                cancellation,
            )
            .await?;
            // A successful checkout is the commit boundary. Always observe this
            // durable write even if cancellation arrives after Git completes.
            tokio::task::spawn_blocking(move || {
                store.restore_archived_thread(
                    &user,
                    &current.id,
                    current
                        .archive_commit
                        .as_deref()
                        .ok_or("snapshot missing")?,
                    &current.worktree_path,
                )
            })
            .await
            .map_err(|_| db_error())?
            .map_err(|_| db_error())?;
            Ok::<_, ServiceError>(())
        }
        .await;
        match result {
            Ok(()) => finish_success(
                operations.as_ref(),
                &operation_id,
                &serde_json::json!({"threadId": thread_id}),
                "Work tree restored.",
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
