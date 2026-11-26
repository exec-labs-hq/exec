use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rusqlite::params;

use super::super::{artifacts::ArtifactStore, db_error, Store};
use super::RetentionResult;

const RETENTION_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
const TOMBSTONE_RETENTION_SECONDS: i64 = 30 * 24 * 60 * 60;

/// Run the retention worker until its host shuts down.
///
/// The host selects the executor and cancellation policy. This loop owns only
/// durable storage maintenance.
pub async fn run_retention(store: Arc<Store>, conversations_root: PathBuf) {
    loop {
        let store = store.clone();
        let root = conversations_root.clone();
        let result = tokio::task::spawn_blocking(move || {
            purge_expired_conversations(
                &store,
                &ArtifactStore::new(root),
                chrono::Utc::now().timestamp() - TOMBSTONE_RETENTION_SECONDS,
            )
        })
        .await;
        if matches!(result, Ok(Err(_))) {
            tracing::warn!(target: "storage", "conversation retention deferred");
        }
        tokio::time::sleep(RETENTION_INTERVAL).await;
    }
}

pub fn purge_expired_conversations(
    store: &Store,
    artifacts: &ArtifactStore,
    cutoff: i64,
) -> Result<u64, String> {
    let mut purged = 0_u64;
    for user_id in store.tombstoned_conversation_users(cutoff)? {
        let result = store.purge_tombstoned_conversations(&user_id, cutoff)?;
        purged = purged.saturating_add(result.conversations);
        for conversation_id in result.conversation_ids {
            if artifacts
                .remove_conversation_storage(&conversation_id)
                .is_err()
            {
                tracing::warn!(target: "storage", conversation_id = %conversation_id, "conversation folder cleanup deferred");
            }
        }
    }
    Ok(purged)
}

impl Store {
    fn tombstoned_conversation_users(&self, cutoff: i64) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT DISTINCT user_id FROM conversations \
                 WHERE deleted_at IS NOT NULL AND deleted_at <= ?1 ORDER BY user_id",
            )
            .map_err(db_error)?;
        let users = statement
            .query_map([cutoff], |row| row.get(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(users)
    }
    /// Physically remove history only after its parent conversation was
    /// previously tombstoned and the explicit retention cutoff has passed.
    ///
    /// The order below respects every foreign key. Artifact rows are owned by
    /// the conversation and are deleted in this transaction. The caller uses
    /// the returned ids to remove the corresponding private folders after the
    /// database commit succeeds.
    pub fn purge_tombstoned_conversations(
        &self,
        user_id: &str,
        cutoff: i64,
    ) -> Result<RetentionResult, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;

        let conversation_filter = "SELECT id FROM conversations \
            WHERE user_id=?1 AND deleted_at IS NOT NULL AND deleted_at <= ?2";
        let conversation_ids = {
            let mut statement = transaction
                .prepare(&format!(
                    "SELECT id FROM conversations WHERE id IN ({conversation_filter}) ORDER BY id"
                ))
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![user_id, cutoff], |row| row.get(0))
                .map_err(db_error)?
                .collect::<Result<Vec<String>, _>>()
                .map_err(db_error)?;
            rows
        };
        let evidence = transaction
            .execute(
                &format!(
                    "DELETE FROM turn_execution_evidence WHERE turn_id IN ( \
                     SELECT id FROM conversation_turns WHERE conversation_id IN ({conversation_filter}) \
                     )"
                ),
                params![user_id, cutoff],
            )
            .map_err(db_error)?;
        let artifact_links = transaction
            .execute(
                &format!(
                    "DELETE FROM conversation_item_artifacts WHERE conversation_item_id IN ( \
                     SELECT id FROM conversation_items WHERE conversation_id IN ({conversation_filter}) \
                     )"
                ),
                params![user_id, cutoff],
            )
            .map_err(db_error)?;
        // `threads.last_active_conversation_id` and an item's optional
        // `turn_id` are historic pointers.  Clear them before removing their
        // targets so the purge works with foreign keys enabled.
        transaction
            .execute(
                &format!(
                    "UPDATE threads SET last_active_conversation_id=NULL \
                     WHERE last_active_conversation_id IN ({conversation_filter})"
                ),
                params![user_id, cutoff],
            )
            .map_err(db_error)?;
        // Pending collection records contain a copy of the original item text.
        // Delete those copies in the same retention transaction before their
        // canonical conversation rows are removed.
        transaction
            .execute(
                &format!(
                    "DELETE FROM cloud_collection_outbox WHERE entity_kind='conversation_item' \
                     AND entity_id IN (SELECT id FROM conversation_items \
                     WHERE conversation_id IN ({conversation_filter}))"
                ),
                params![user_id, cutoff],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                &format!(
                    "UPDATE conversation_items SET turn_id=NULL \
                     WHERE conversation_id IN ({conversation_filter})"
                ),
                params![user_id, cutoff],
            )
            .map_err(db_error)?;
        let turns = transaction
            .execute(
                &format!(
                    "DELETE FROM conversation_turns WHERE conversation_id IN ({conversation_filter})"
                ),
                params![user_id, cutoff],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                &format!(
                    "DELETE FROM conversation_search_fts WHERE rowid IN ( \
                     SELECT rowid FROM conversation_items WHERE conversation_id IN ({conversation_filter}) \
                     )"
                ),
                params![user_id, cutoff],
            )
            .map_err(db_error)?;
        let items = transaction
            .execute(
                &format!(
                    "DELETE FROM conversation_items WHERE conversation_id IN ({conversation_filter})"
                ),
                params![user_id, cutoff],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                &format!(
                    "DELETE FROM artifact_objects WHERE conversation_id IN ({conversation_filter})"
                ),
                params![user_id, cutoff],
            )
            .map_err(db_error)?;
        let delete_conversations = conversation_filter.replacen("SELECT id", "DELETE", 1);
        let conversations = transaction
            .execute(&delete_conversations, params![user_id, cutoff])
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;

        Ok(RetentionResult {
            conversation_ids,
            conversations: conversations as u64,
            turns: turns as u64,
            items: items as u64,
            evidence: evidence as u64,
            artifact_links: artifact_links as u64,
        })
    }
}
