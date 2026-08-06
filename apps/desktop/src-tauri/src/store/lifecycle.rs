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

use rusqlite::params;
use serde::Serialize;

use super::{db_error, migrations, Store};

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
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RetentionResult {
    pub conversations: u64,
    pub turns: u64,
    pub items: u64,
    pub evidence: u64,
    pub artifact_links: u64,
}

/// Metadata for an artifact whose database references have all been removed.
/// The filesystem layer receives only these content identities, never a raw
/// persisted path supplied by an untrusted caller.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UnreferencedArtifact {
    pub id: String,
    pub sha256: String,
}

impl Store {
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
    /// The order below respects every foreign key.  Artifact objects are not
    /// removed here: a later artifact garbage-collection pass can prove that a
    /// content-addressed file is unreferenced before touching it.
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
        let delete_conversations = conversation_filter.replacen("SELECT id", "DELETE", 1);
        let conversations = transaction
            .execute(&delete_conversations, params![user_id, cutoff])
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;

        Ok(RetentionResult {
            conversations: conversations as u64,
            turns: turns as u64,
            items: items as u64,
            evidence: evidence as u64,
            artifact_links: artifact_links as u64,
        })
    }

    /// Find artifact objects that have no live ledger or execution-evidence
    /// reference and are old enough for an explicit cleanup policy.
    pub(crate) fn unreferenced_artifacts(
        &self,
        user_id: &str,
        created_before: i64,
    ) -> Result<Vec<UnreferencedArtifact>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT artifact.id, artifact.sha256 \
                 FROM artifact_objects AS artifact \
                 WHERE artifact.user_id=?1 \
                   AND artifact.deleted_at IS NULL \
                   AND artifact.created_at <= ?2 \
                   AND NOT EXISTS ( \
                     SELECT 1 FROM conversation_item_artifacts AS link \
                     WHERE link.artifact_id=artifact.id \
                   ) \
                   AND NOT EXISTS ( \
                     SELECT 1 FROM turn_execution_evidence AS evidence \
                     WHERE evidence.patch_artifact_id=artifact.id \
                        OR evidence.verification_artifact_id=artifact.id \
                   ) \
                 ORDER BY artifact.created_at ASC, artifact.id ASC",
            )
            .map_err(db_error)?;
        let artifacts = statement
            .query_map(params![user_id, created_before], |row| {
                Ok(UnreferencedArtifact {
                    id: row.get(0)?,
                    sha256: row.get(1)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(artifacts)
    }

    /// Record that a content-addressed file was successfully removed.
    ///
    /// This runs after filesystem GC, never before it.  A failed file removal
    /// therefore leaves the database retryable rather than creating a dangling
    /// reference to data that no longer exists.
    pub(crate) fn mark_artifacts_deleted(
        &self,
        user_id: &str,
        artifact_ids: &[String],
        now: i64,
    ) -> Result<u64, String> {
        if artifact_ids.is_empty() {
            return Ok(0);
        }
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        let mut marked = 0_u64;
        for id in artifact_ids {
            marked += transaction
                .execute(
                    "UPDATE artifact_objects SET deleted_at=?1, entity_version=entity_version+1 \
                     WHERE id=?2 AND user_id=?3 AND deleted_at IS NULL \
                       AND NOT EXISTS ( \
                         SELECT 1 FROM conversation_item_artifacts AS link \
                         WHERE link.artifact_id=artifact_objects.id \
                       ) \
                       AND NOT EXISTS ( \
                         SELECT 1 FROM turn_execution_evidence AS evidence \
                         WHERE evidence.patch_artifact_id=artifact_objects.id \
                            OR evidence.verification_artifact_id=artifact_objects.id \
                       )",
                    params![now, id, user_id],
                )
                .map_err(db_error)? as u64;
        }
        transaction.commit().map_err(db_error)?;
        Ok(marked)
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
    fn artifact_gc_candidates_must_have_no_ledger_or_evidence_reference() {
        let store = store_with_conversation();
        let connection = store.connection.lock().unwrap();
        connection
            .execute_batch(
                "INSERT INTO artifact_objects( \
                   id,user_id,sha256,byte_count,media_type,classification,storage_path,created_at \
                 ) VALUES \
                   ('free','user-1','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1,'text/plain','other','aa/free',1), \
                   ('linked','user-1','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',1,'text/plain','other','bb/linked',1); \
                 INSERT INTO conversation_items( \
                   id,conversation_id,user_id,sequence,source,kind,content_origin,rights_basis,created_at \
                 ) VALUES('item-link','conversation-1','user-1',1,'host','artifact_ref','system_generated','system',1); \
                 INSERT INTO conversation_item_artifacts( \
                   id,conversation_item_id,artifact_id,relation,created_at \
                 ) VALUES('link-1','item-link','linked','other',1);",
            )
            .unwrap();
        drop(connection);

        assert_eq!(
            store.unreferenced_artifacts("user-1", 10).unwrap(),
            vec![UnreferencedArtifact {
                id: "free".into(),
                sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(),
            }]
        );
        assert_eq!(
            store
                .mark_artifacts_deleted("user-1", &["free".into()], 20)
                .unwrap(),
            1
        );
        assert!(store
            .unreferenced_artifacts("user-1", 10)
            .unwrap()
            .is_empty());
    }
}
