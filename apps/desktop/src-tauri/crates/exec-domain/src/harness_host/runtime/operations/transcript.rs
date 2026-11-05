//! transcript operation bodies.

use super::super::*;

pub async fn harness_conversation_snapshot(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
    after_sequence: Option<i64>,
    before_sequence: Option<i64>,
    limit: Option<i64>,
) -> Result<HarnessConversationSnapshot, ServiceError> {
    if after_sequence.is_some() && before_sequence.is_some() {
        return Err(ServiceError::new(
            "invalid_page",
            "This conversation page could not be loaded.",
            false,
        ));
    }
    let limit = limit.unwrap_or(1_000).clamp(1, 1_000);
    let runtime = runtime.clone();
    tokio::task::spawn_blocking(move || {
        runtime
            .ensure_artifact_recovery()
            .map_err(|_| local_output_read_error())?;
        let (binding, read_only) = runtime
            .store
            .conversation_history_binding(&user_id, &conversation_id)
            .map_err(ledger_error)?
            .ok_or(LedgerError::UnknownConversation)
            .map_err(ledger_error)?;
        let items = if before_sequence.is_some() {
            runtime.store.conversation_timeline_before(
                &user_id,
                &conversation_id,
                before_sequence,
                limit,
            )
        } else {
            runtime.store.conversation_timeline(
                &user_id,
                &conversation_id,
                after_sequence.unwrap_or(0).max(0),
                limit,
            )
        }
        .map_err(ledger_error)?;
        let turns = runtime
            .store
            .conversation_turns_for_window(&user_id, &conversation_id, &items)
            .map_err(ledger_error)?;
        let tasks = runtime
            .store
            .conversation_subagent_tasks(&user_id, &conversation_id)
            .map_err(ledger_error)?;
        Ok::<_, ServiceError>(HarnessConversationSnapshot {
            binding,
            items,
            turns,
            tasks,
            read_only,
        })
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

pub async fn harness_item_content_blocks(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    item_id: String,
    after_ordinal: Option<i64>,
    limit: Option<i64>,
) -> Result<HarnessContentBlockPage, ServiceError> {
    let runtime = runtime.clone();
    tokio::task::spawn_blocking(move || {
        let (blocks, has_more) = runtime
            .store
            .content_blocks_page(
                &user_id,
                &item_id,
                after_ordinal.unwrap_or(-1),
                limit.unwrap_or(64),
            )
            .map_err(ledger_error)?;
        Ok(HarnessContentBlockPage { blocks, has_more })
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

pub async fn harness_item_artifacts(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    item_id: String,
) -> Result<Vec<crate::store::ItemArtifactSummary>, ServiceError> {
    let runtime = runtime.clone();
    tokio::task::spawn_blocking(move || {
        let artifacts = runtime
            .store
            .item_artifacts(&user_id, &item_id)
            .map_err(|_| local_output_read_error())?;
        Ok(artifacts)
    })
    .await
    .map_err(|_| ServiceError::internal())?
}
