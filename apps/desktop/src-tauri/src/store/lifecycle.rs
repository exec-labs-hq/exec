//! Local SQLite lifecycle operations.
//!
//! These operations are intentionally explicit.  Normal application activity
//! never deletes history or rewrites the search index.  A caller must choose a
//! retention cutoff or request a repair, which keeps the local ledger
//! recoverable and makes maintenance behavior easy to audit.

// L5 deliberately exposes no maintenance UI.  The upcoming settings and
// recovery flows call these tested local-only primitives, so retain them even
// before that user-facing wiring lands.
#![allow(dead_code)]

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rusqlite::params;
use serde::Serialize;

use super::{artifacts::ArtifactStore, db_error, migrations, Store};

const RETENTION_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
const TOMBSTONE_RETENTION_SECONDS: i64 = 30 * 24 * 60 * 60;

pub(crate) fn spawn_retention(store: Arc<Store>, conversations_root: PathBuf) {
    tauri::async_runtime::spawn(async move {
        loop {
            let store = store.clone();
            let root = conversations_root.clone();
            let result = tauri::async_runtime::spawn_blocking(move || {
                purge_expired_conversations(
                    &store,
                    &ArtifactStore::new(root),
                    chrono::Utc::now().timestamp() - TOMBSTONE_RETENTION_SECONDS,
                )
            })
            .await;
            if let Ok(Err(error)) = result {
                eprintln!("[storage] conversation retention deferred: {error}");
            }
            tokio::time::sleep(RETENTION_INTERVAL).await;
        }
    });
}

fn purge_expired_conversations(
    store: &Store,
    artifacts: &ArtifactStore,
    cutoff: i64,
) -> Result<u64, String> {
    let mut purged = 0_u64;
    for user_id in store.tombstoned_conversation_users(cutoff)? {
        let result = store.purge_tombstoned_conversations(&user_id, cutoff)?;
        purged = purged.saturating_add(result.conversations);
        for conversation_id in result.conversation_ids {
            if let Err(error) = artifacts.remove_conversation_storage(&conversation_id) {
                eprintln!(
                    "[storage] conversation folder cleanup deferred for {conversation_id}: {error}"
                );
            }
        }
    }
    Ok(purged)
}

/// A non-sensitive snapshot of the local database's operational health.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoreHealth {
    pub schema_version: i64,
    pub quick_check_ok: bool,
    pub foreign_key_violations: i64,
    pub searchable_items: i64,
    pub indexed_items: i64,
}

impl StoreHealth {
    pub(crate) fn is_healthy(&self) -> bool {
        self.schema_version == migrations::latest_version()
            && self.quick_check_ok
            && self.foreign_key_violations == 0
            && self.searchable_items == self.indexed_items
    }
}

/// Counts from a deliberate physical purge of already-tombstoned history.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RetentionResult {
    pub conversation_ids: Vec<String>,
    pub conversations: u64,
    pub turns: u64,
    pub items: u64,
    pub evidence: u64,
    pub artifact_links: u64,
}

impl Store {
    fn tombstoned_conversation_users(&self, cutoff: i64) -> Result<Vec<String>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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

    /// Check SQLite integrity and verify that the external-content FTS index
    /// has exactly the same document count as its source view.
    pub(crate) fn health_check(&self) -> Result<StoreHealth, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let quick_checks = connection
            .prepare("PRAGMA quick_check")
            .map_err(db_error)?
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        connection
            .execute(
                "INSERT INTO conversation_search_fts(conversation_search_fts) VALUES('integrity-check')",
                [],
            )
            .map_err(db_error)?;
        let schema_version = connection
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let foreign_key_violations = connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .map_err(db_error)?;
        let searchable_items = connection
            .query_row(
                "SELECT COUNT(*) FROM conversation_search_source",
                [],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        // An external-content FTS table reads rows from its source view when
        // counted directly.  Its docsize shadow table is the authoritative
        // count of documents that are actually indexed.
        let indexed_items = connection
            .query_row(
                "SELECT COUNT(*) FROM conversation_search_fts_docsize",
                [],
                |row| row.get(0),
            )
            .map_err(db_error)?;

        Ok(StoreHealth {
            schema_version,
            quick_check_ok: quick_checks.len() == 1 && quick_checks[0] == "ok",
            foreign_key_violations,
            searchable_items,
            indexed_items,
        })
    }

    /// Rebuild FTS from canonical, currently visible ledger rows.
    ///
    /// It is safe to run after a crash or an interrupted development build.
    /// The index contains no information that is absent from SQLite's
    /// canonical `conversation_items` table.
    pub(crate) fn rebuild_search_index(&self) -> Result<(), String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        connection
            .execute(
                "INSERT INTO conversation_search_fts(conversation_search_fts) VALUES('rebuild')",
                [],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Physically remove history only after its parent conversation was
    /// previously tombstoned and the explicit retention cutoff has passed.
    ///
    /// The order below respects every foreign key. Artifact rows are owned by
    /// the conversation and are deleted in this transaction. The caller uses
    /// the returned ids to remove the corresponding private folders after the
    /// database commit succeeds.
    pub(crate) fn purge_tombstoned_conversations(
        &self,
        user_id: &str,
        cutoff: i64,
    ) -> Result<RetentionResult, String> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{
        ledger::{AppendItem, ContentOrigin, ItemKind, ItemSource},
        tests::store_with_conversation,
    };

    fn append_searchable_item(store: &Store, id: &str, text: &str) {
        store
            .append_item(AppendItem {
                id,
                conversation_id: "conversation-1",
                user_id: "user-1",
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some(text),
                payload_json: None,
                now: 10,
            })
            .unwrap();
    }

    #[test]
    fn health_detects_and_rebuild_repairs_a_missing_search_document() {
        let store = store_with_conversation();
        append_searchable_item(&store, "item-1", "durable search document");
        assert!(store.health_check().unwrap().is_healthy());

        store
            .connection
            .lock()
            .unwrap()
            .execute("DELETE FROM conversation_search_fts", [])
            .unwrap();
        let unhealthy = store.health_check().unwrap();
        assert!(!unhealthy.is_healthy());
        assert_eq!(unhealthy.searchable_items, 1);
        assert_eq!(unhealthy.indexed_items, 0);

        store.rebuild_search_index().unwrap();
        assert!(store.health_check().unwrap().is_healthy());
    }

    #[test]
    fn repository_tombstone_removes_search_visibility_before_retention() {
        let store = store_with_conversation();
        append_searchable_item(&store, "item-1", "remove this searchable history");
        assert_eq!(
            store
                .search_conversation_items("user-1", "searchable", 10)
                .unwrap()
                .len(),
            1
        );

        store
            .soft_delete_repository("user-1", "repository-1")
            .unwrap();
        assert!(store
            .search_conversation_items("user-1", "searchable", 10)
            .unwrap()
            .is_empty());
        assert_eq!(
            store
                .connection
                .lock()
                .unwrap()
                .query_row(
                    "SELECT COUNT(*) FROM conversation_items WHERE deleted_at IS NOT NULL",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
    }

    #[test]
    fn retention_only_purges_history_that_was_already_tombstoned() {
        let store = store_with_conversation();
        append_searchable_item(&store, "item-1", "keep until deleted");

        let no_op = store.purge_tombstoned_conversations("user-1", 100).unwrap();
        assert_eq!(no_op, RetentionResult::default());

        store
            .soft_delete_repository("user-1", "repository-1")
            .unwrap();
        let purged = store
            .purge_tombstoned_conversations("user-1", i64::MAX)
            .unwrap();
        assert_eq!(purged.conversations, 1);
        assert_eq!(purged.items, 1);
        assert_eq!(
            store
                .connection
                .lock()
                .unwrap()
                .query_row("SELECT COUNT(*) FROM conversations", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn retention_removes_the_purged_conversation_folder() {
        let store = store_with_conversation();
        let root = std::env::temp_dir().join(format!(
            "exec-retention-artifacts-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let conversation = root.join("conversation-1");
        std::fs::create_dir_all(&conversation).unwrap();
        std::fs::write(conversation.join("tool-output.txt"), b"complete output").unwrap();
        store
            .connection
            .lock()
            .unwrap()
            .execute(
                "UPDATE conversations SET deleted_at=10 WHERE id='conversation-1'",
                [],
            )
            .unwrap();

        let purged = purge_expired_conversations(&store, &ArtifactStore::new(&root), 10).unwrap();

        assert_eq!(purged, 1);
        assert!(!conversation.exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
