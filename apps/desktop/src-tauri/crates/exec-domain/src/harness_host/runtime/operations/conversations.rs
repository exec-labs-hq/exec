//! conversations operation bodies.

use super::super::*;
use crate::store::ledger::{DigestPage, DigestQuery};

pub async fn harness_thread_conversation_page(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    thread_id: String,
    cursor: Option<String>,
    limit: Option<i64>,
) -> Result<ConversationListPage, ServiceError> {
    let store = runtime.store.clone();
    let limit = limit.unwrap_or(CONVERSATION_PAGE_LIMIT);
    run_ledger(move || store.conversation_list_page(&user_id, &thread_id, cursor.as_deref(), limit))
        .await
}

pub async fn harness_conversation_rename(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
    title: String,
) -> Result<(), ServiceError> {
    let title = Store::user_conversation_title(&title).ok_or_else(|| {
        ServiceError::new(
            "invalid_title",
            "Use a title of up to 80 characters.",
            false,
        )
    })?;
    let store = runtime.store.clone();
    run_ledger(move || store.set_conversation_user_title(&user_id, &conversation_id, &title)).await
}

pub async fn harness_thread_current_conversations(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    thread_id: String,
) -> Result<Vec<ConversationListItem>, ServiceError> {
    let session_ids = runtime.current_session_ids(&user_id)?;
    let store = runtime.store.clone();
    run_ledger(move || {
        store.conversation_list_items_for_sessions(&user_id, &thread_id, &session_ids)
    })
    .await
}

/// What the voice may say about recent chats: derived from the ledger, so it covers typed and spoken
/// requests alike and survives a restart. What is running comes from the Host's own record of active
/// turns, the same one the busy guard uses, so "working" is never claimed for a turn nothing is running.
pub async fn harness_voice_task_digest(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    about: Option<String>,
) -> Result<DigestPage, ServiceError> {
    let running = runtime.conversations_with_active_turn(&user_id);
    let store = runtime.store.clone();
    let now = chrono::Utc::now().timestamp();
    run_ledger(move || {
        store.recent_task_digests(DigestQuery {
            user_id: &user_id,
            about: about.as_deref(),
            limit: 6,
            now,
            running_conversations: &running,
        })
    })
    .await
}

pub async fn harness_thread_restore(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    thread_id: String,
) -> Result<HarnessThreadRestore, ServiceError> {
    let runtime = runtime.clone();
    let conversation = tokio::task::spawn_blocking(move || {
        runtime.ensure_artifact_recovery()?;
        runtime
            .store
            .thread_last_active_restore(&user_id, &thread_id, 1_000)
            .map(|restore| {
                restore.map(|restore| HarnessConversationSnapshot {
                    binding: restore.binding,
                    items: restore.items,
                    turns: restore.turns,
                    tasks: restore.tasks,
                    read_only: restore.read_only,
                })
            })
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| {
        ServiceError::new(
            "workspace_unavailable",
            "The local workspace is unavailable.",
            true,
        )
    })?;
    Ok(HarnessThreadRestore { conversation })
}

pub async fn harness_conversation_open(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
) -> Result<HarnessConversationSnapshot, ServiceError> {
    let runtime = runtime.clone();
    tokio::task::spawn_blocking(move || {
        runtime.ensure_artifact_recovery().map_err(|_| {
            ServiceError::new(
                "workspace_unavailable",
                "The local workspace is unavailable.",
                true,
            )
        })?;
        runtime
            .store
            .open_conversation(&user_id, &conversation_id, 1_000)
            .map(|restore| HarnessConversationSnapshot {
                binding: restore.binding,
                items: restore.items,
                turns: restore.turns,
                tasks: restore.tasks,
                read_only: restore.read_only,
            })
            .map_err(ledger_error)
    })
    .await
    .map_err(|_| ServiceError::internal())?
}
