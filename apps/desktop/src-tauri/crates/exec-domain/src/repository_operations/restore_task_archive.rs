use super::*;

/// Task restore and permanent deletion hold the same scope admission lease.
pub async fn restore_archived_task(
    supervisor: Arc<dyn ArchiveSupervisor>,
    store: Arc<Store>,
    user: String,
    conversation: String,
) -> Result<serde_json::Value, ServiceError> {
    let lookup = store.clone();
    let owner = user.clone();
    let id = conversation.clone();
    let scope = tokio::task::spawn_blocking(move || lookup.archived_task_scope(&owner, &id))
        .await
        .map_err(|_| db_error())?
        .map_err(|_| db_error())?
        .ok_or_else(|| safe_error("not_found", "The task archive no longer exists.", false))?;
    let _lease = supervisor.admit_thread_archive(&user, &scope).await?;
    let id = conversation.clone();
    tokio::task::spawn_blocking(move || store.restore_archived_task(&user, &id))
        .await
        .map_err(|_| db_error())?
        .map_err(|_| safe_error("not_found", "The task archive no longer exists.", false))?;
    Ok(serde_json::json!({"conversationId": conversation}))
}
