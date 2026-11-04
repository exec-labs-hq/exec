use super::*;

/// A legacy Task archive owns one chat; a personal archive owns its exclusive scope.
pub async fn start_delete_archived_task(
    operations: Arc<dyn Operations>,
    supervisor: Arc<dyn ArchiveSupervisor>,
    private: PrivateRoots,
    store: Arc<Store>,
    user: String,
    conversation: String,
) -> Result<OperationSnapshot, ServiceError> {
    if conversation.is_empty()
        || conversation.len() > 80
        || !conversation
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return Err(safe_error(
            "invalid_archive",
            "This archived task could not be deleted.",
            false,
        ));
    }
    let lookup = store.clone();
    let owner = user.clone();
    let id = conversation.clone();
    let scope = tokio::task::spawn_blocking(move || lookup.archived_task_scope(&owner, &id))
        .await
        .map_err(|_| db_error())?
        .map_err(|_| db_error())?
        .ok_or_else(|| safe_error("not_found", "The task archive no longer exists.", false))?;
    let (snapshot, mut cancellation) = accept(
        operations.as_ref(),
        OperationKind::RemoveWorktree,
        Some(format!("archive-task:{user}:{conversation}")),
        "Deleting archived task...",
    )?;
    let operation_id = snapshot.id.clone();
    tokio::spawn(async move {
        let result=async {
            let _lease=supervisor.admit_thread_archive(&user,&scope).await?;
            let data_store=store.clone();let data_user=user.clone();let data_id=conversation.clone();let roots=private.clone();
            let paths=tokio::task::spawn_blocking(move || {
                let data=data_store.archived_task_deletion_data(&data_user,&data_id).map_err(|_|db_error())?;
                data_store.purge_archived_task_with_cleanup(&data_user,&data_id,true,|_|Ok(())).map_err(|_|safe_error("archive_data_in_use","Another chat still uses this task's files.",false))?;
                let mut paths=super::delete_archive_files::owned_chat_paths(&roots,&data.conversation_ids,&data.staging_names)?;
                if let Some(thread)=&data.personal_scope {
                    let scope=super::delete_archive_files::owned_personal_scope_path(&roots,thread)?;
                    // Unsaved Canvas drafts live beside the folder and go with it.
                    paths.extend(crate::paths::drafts_path_for_task_scope(&scope));
                    paths.push(scope);
                }
                Ok::<_,ServiceError>(paths)
            }).await.map_err(|_|db_error())??;
            tokio::select! { biased; _=cancellation.cancelled()=>return Err(safe_error("cancelled","Deletion cancelled.",true)), _=tokio::task::yield_now()=>{} }
            tokio::task::spawn_blocking(move || {
                store.purge_archived_task_with_cleanup(&user,&conversation,false,|candidates| {
                    let mut paths=paths;
                    paths.extend(super::delete_archive_files::legacy_blob_paths(&private,&candidates).map_err(|_|"unsafe task attachment".to_owned())?);
                    super::delete_archive_files::remove_paths(&paths).map_err(|_|"task attachment cleanup failed".to_owned())
                }).map_err(|_|db_error())
            }).await.map_err(|_|db_error())??;
            Ok::<_,ServiceError>(())
        }.await;
        match result {
            Ok(()) => finish_success(
                operations.as_ref(),
                &operation_id,
                &serde_json::json!({"deleted":true}),
                "Archived task deleted.",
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
