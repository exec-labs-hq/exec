use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use crate::reliability::ServiceError;
use crate::store::Store;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivedTaskResult {
    pub conversation_id: String,
}

/// Admission stays held until the Task archive marker has committed.
pub trait TaskArchiveLease: Send {}

pub type TaskArchiveCloseFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Box<dyn TaskArchiveLease>, ServiceError>> + Send + 'a>>;

/// The one Harness Host action Task archival needs.
///
/// The domain never obtains a process runtime or an application handle. The
/// host implementation must hold the thread archive lease while it closes the
/// conversation, so no send or resume can race an archive after admission.
pub trait TaskArchiveSupervisor: Send + Sync {
    fn close_task_conversation<'a>(
        &'a self,
        user_id: &'a str,
        thread_id: &'a str,
        conversation_id: &'a str,
    ) -> TaskArchiveCloseFuture<'a>;
}

/// Archive one standalone Task through the native lifecycle rather than merely
/// hiding it in the renderer. A Task is a conversation inside a shared scope,
/// so only the conversation is soft-archived and its durable history remains.
pub async fn archive_task_conversation_for_user(
    supervisor: &dyn TaskArchiveSupervisor,
    store: Arc<Store>,
    user_id: String,
    conversation_id: String,
) -> Result<ArchivedTaskResult, ServiceError> {
    let candidate_store = store.clone();
    let candidate_user = user_id.clone();
    let candidate_conversation = conversation_id.clone();
    let thread_id = tokio::task::spawn_blocking(move || {
        candidate_store.task_archive_candidate(&candidate_user, &candidate_conversation)
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| ServiceError::internal())?;

    let _lease = supervisor
        .close_task_conversation(&user_id, &thread_id, &conversation_id)
        .await?;

    let archive_user = user_id;
    let archive_conversation = conversation_id.clone();
    tokio::task::spawn_blocking(move || {
        store.archive_task_conversation(
            &archive_user,
            &archive_conversation,
            chrono::Utc::now().timestamp(),
        )
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| {
        ServiceError::new(
            "task_unavailable",
            "This task is no longer available.",
            true,
        )
    })?;

    Ok(ArchivedTaskResult { conversation_id })
}
