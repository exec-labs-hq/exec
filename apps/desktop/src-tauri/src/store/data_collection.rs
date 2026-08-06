//! Repository-scoped, opt-in collection policy and durable local outbox.
//!
//! This module is the privacy boundary for future cloud ingestion.  A missing
//! policy means local-only.  The ledger calls `queue_item_if_eligible` inside
//! its append transaction, so a shared item is either durable together with its
//! policy snapshot and outbox row or not durable at all.
#![allow(dead_code)]

use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{
    db_error,
    ledger::{AppendItem, ItemKind, ItemSource},
    Store,
};

const POLICY_VERSION: &str = "2026-08-02";
const OUTBOX_ENTITY_KIND: &str = "conversation_item";
const RETRY_BACKOFF_SECONDS: i64 = 60;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RepositorySharingMode {
    LocalOnly,
    ShareForImprovement,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RepositorySharingStatus {
    pub repository_id: String,
    pub mode: RepositorySharingMode,
    pub policy_id: Option<String>,
    pub effective_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CollectionEnvelope {
    pub schema_version: u8,
    pub installation_id: String,
    pub repository_id: String,
    pub thread_id: String,
    pub conversation_id: String,
    pub item_id: String,
    pub sequence: i64,
    pub source: String,
    pub kind: String,
    pub content_origin: String,
    pub rights_basis: String,
    pub text_content: String,
    pub content_sha256: String,
    pub policy_snapshot_id: String,
    pub policy_version: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PendingCollectionUpload {
    pub outbox_id: String,
    pub payload_sha256: String,
    pub envelope: CollectionEnvelope,
}

/// Minimal authenticated-ingestion boundary.
///
/// A production HTTP client can implement this trait without teaching SQLite
/// or the ledger about transport details.  Tests use a deterministic fake.
pub(crate) trait CollectionIngestionClient {
    fn submit(&self, upload: &PendingCollectionUpload) -> Result<String, String>;
}

impl Store {
    pub(crate) fn repository_sharing_statuses(
        &self,
        user_id: &str,
    ) -> Result<Vec<RepositorySharingStatus>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT repository.id,policy.id,policy.effective_at \
                 FROM repositories AS repository \
                 LEFT JOIN repository_data_policies AS policy \
                   ON policy.repository_id=repository.id AND policy.disabled_at IS NULL \
                 WHERE repository.user_id=?1 AND repository.deleted_at IS NULL \
                 ORDER BY repository.name COLLATE NOCASE,repository.id",
            )
            .map_err(db_error)?;
        let statuses = statement
            .query_map([user_id], |row| {
                let policy_id: Option<String> = row.get(1)?;
                Ok(RepositorySharingStatus {
                    repository_id: row.get(0)?,
                    mode: if policy_id.is_some() {
                        RepositorySharingMode::ShareForImprovement
                    } else {
                        RepositorySharingMode::LocalOnly
                    },
                    policy_id,
                    effective_at: row.get(2)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(statuses)
    }

    pub(crate) fn repository_sharing_status(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<RepositorySharingStatus, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let policy = connection
            .query_row(
                "SELECT id,effective_at FROM repository_data_policies \
                 WHERE repository_id=?1 AND user_id=?2 AND disabled_at IS NULL \
                 ORDER BY effective_at DESC LIMIT 1",
                params![repository_id, user_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        Ok(match policy {
            Some((policy_id, effective_at)) => RepositorySharingStatus {
                repository_id: repository_id.into(),
                mode: RepositorySharingMode::ShareForImprovement,
                policy_id: Some(policy_id),
                effective_at: Some(effective_at),
            },
            None => RepositorySharingStatus {
                repository_id: repository_id.into(),
                mode: RepositorySharingMode::LocalOnly,
                policy_id: None,
                effective_at: None,
            },
        })
    }

    /// Enable sharing for future eligible activity in one owned repository.
    /// Existing local history is intentionally never queued here.
    pub(crate) fn enable_repository_sharing(
        &self,
        user_id: &str,
        repository_id: &str,
        now: i64,
    ) -> Result<RepositorySharingStatus, String> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        let owned = transaction
            .query_row(
                "SELECT 1 FROM repositories WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![repository_id, user_id],
                |_| Ok(()),
            )
            .optional()
            .map_err(db_error)?
            .is_some();
        if !owned {
            return Err("unknown repository".into());
        }
        transaction
            .execute(
                "UPDATE repository_data_policies SET disabled_at=?1 \
                 WHERE repository_id=?2 AND user_id=?3 AND disabled_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        let policy_id = uuid::Uuid::new_v4().to_string();
        let snapshot_id = uuid::Uuid::new_v4().to_string();
        let snapshot_sha256 = hash_text(&format!(
            "{policy_id}:{repository_id}:{user_id}:share_for_improvement:{POLICY_VERSION}:{now}"
        ));
        transaction
            .execute(
                "INSERT INTO repository_data_policies( \
                   id,repository_id,user_id,mode,policy_version,effective_at,created_at \
                 ) VALUES(?1,?2,?3,'share_for_improvement',?4,?5,?5)",
                params![policy_id, repository_id, user_id, POLICY_VERSION, now],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO collection_policy_snapshots( \
                   id,policy_id,repository_id,user_id,mode,policy_version,effective_at,created_at,snapshot_sha256 \
                 ) VALUES(?1,?2,?3,?4,'share_for_improvement',?5,?6,?6,?7)",
                params![snapshot_id, policy_id, repository_id, user_id, POLICY_VERSION, now, snapshot_sha256],
            )
            .map_err(db_error)?;
        ensure_installation(&transaction, now).map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(RepositorySharingStatus {
            repository_id: repository_id.into(),
            mode: RepositorySharingMode::ShareForImprovement,
            policy_id: Some(policy_id),
            effective_at: Some(now),
        })
    }

    /// Stop collection immediately and remove every payload that has not been
    /// delivered. Previously issued receipts remain untouched because they no
    /// longer contain an uploadable local payload.
    pub(crate) fn disable_repository_sharing(
        &self,
        user_id: &str,
        repository_id: &str,
        now: i64,
    ) -> Result<bool, String> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE repository_data_policies SET disabled_at=?1 \
                 WHERE repository_id=?2 AND user_id=?3 AND disabled_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "DELETE FROM cloud_collection_outbox \
                 WHERE repository_id=?1 AND user_id=?2 AND delivered_at IS NULL",
                params![repository_id, user_id],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(changed > 0)
    }

    pub(crate) fn pending_collection_uploads(
        &self,
        now: i64,
        limit: i64,
    ) -> Result<Vec<PendingCollectionUpload>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT id,payload_sha256,payload_json FROM cloud_collection_outbox \
                 WHERE delivered_at IS NULL AND next_attempt_at <= ?1 \
                 ORDER BY created_at,id LIMIT ?2",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![now, limit.clamp(1, 100)], |row| {
                let payload_json: String = row.get(2)?;
                let envelope = serde_json::from_str(&payload_json).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        payload_json.len(),
                        rusqlite::types::Type::Text,
                        Box::new(error),
                    )
                })?;
                Ok(PendingCollectionUpload {
                    outbox_id: row.get(0)?,
                    payload_sha256: row.get(1)?,
                    envelope,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(rows)
    }

    /// Drain due outbox rows through an authenticated transport implementation.
    /// Failed attempts remain local and retryable; the transport error is never
    /// persisted verbatim because it can contain sensitive server detail.
    pub(crate) fn drain_collection_outbox<C: CollectionIngestionClient>(
        &self,
        client: &C,
        now: i64,
        limit: i64,
    ) -> Result<u64, String> {
        let pending = self.pending_collection_uploads(now, limit)?;
        let mut delivered = 0;
        for upload in pending {
            match client.submit(&upload) {
                Ok(receipt_id) => {
                    delivered +=
                        self.mark_collection_delivered(&upload.outbox_id, &receipt_id, now)?;
                }
                Err(_) => self.record_collection_failure(&upload.outbox_id, now)?,
            }
        }
        Ok(delivered)
    }

    fn mark_collection_delivered(
        &self,
        outbox_id: &str,
        receipt_id: &str,
        now: i64,
    ) -> Result<u64, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        connection
            .execute(
                "UPDATE cloud_collection_outbox SET receipt_id=?1,delivered_at=?2,last_error=NULL \
             WHERE id=?3 AND delivered_at IS NULL",
                params![receipt_id, now, outbox_id],
            )
            .map(|changed| changed as u64)
            .map_err(db_error)
    }

    fn record_collection_failure(&self, outbox_id: &str, now: i64) -> Result<(), String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        connection.execute(
            "UPDATE cloud_collection_outbox \
             SET attempt_count=attempt_count+1,next_attempt_at=?1,last_error='temporarily unavailable' \
             WHERE id=?2 AND delivered_at IS NULL",
            params![now.saturating_add(RETRY_BACKOFF_SECONDS), outbox_id],
        ).map_err(db_error)?;
        Ok(())
    }
}

pub(super) fn queue_item_if_eligible(
    transaction: &Transaction<'_>,
    item: &AppendItem<'_>,
    thread_id: &str,
    sequence: i64,
    content_sha256: Option<&str>,
) -> Result<(), rusqlite::Error> {
    let Some(text) = eligible_text(item) else {
        return Ok(());
    };
    let policy: Option<(String, String, String)> = transaction
        .query_row(
            "SELECT snapshot.id,snapshot.policy_version,installation.id \
         FROM conversations AS conversation \
         JOIN threads AS thread ON thread.id=conversation.thread_id \
         JOIN repository_data_policies AS policy ON policy.repository_id=thread.repository_id \
         JOIN collection_policy_snapshots AS snapshot ON snapshot.policy_id=policy.id \
         JOIN collection_installations AS installation \
         WHERE conversation.id=?1 AND conversation.user_id=?2 \
           AND policy.disabled_at IS NULL \
         ORDER BY policy.effective_at DESC LIMIT 1",
            params![item.conversation_id, item.user_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((policy_snapshot_id, policy_version, installation_id)) = policy else {
        return Ok(());
    };
    let repository_id: String = transaction.query_row(
        "SELECT repository_id FROM threads WHERE id=?1",
        [thread_id],
        |row| row.get(0),
    )?;
    let envelope = CollectionEnvelope {
        schema_version: 1,
        installation_id: installation_id.clone(),
        repository_id: repository_id.clone(),
        thread_id: thread_id.into(),
        conversation_id: item.conversation_id.into(),
        item_id: item.id.into(),
        sequence,
        source: item.source.as_str().into(),
        kind: item.kind.as_str().into(),
        content_origin: item.content_origin.as_str().into(),
        rights_basis: item.rights_basis.into(),
        text_content: text.into(),
        content_sha256: content_sha256.unwrap_or_default().into(),
        policy_snapshot_id: policy_snapshot_id.clone(),
        policy_version,
    };
    let payload_json = serde_json::to_string(&envelope).expect("collection envelope serializes");
    let payload_sha256 = hash_text(&payload_json);
    transaction.execute(
        "INSERT INTO cloud_collection_outbox( \
           id,installation_id,user_id,repository_id,policy_snapshot_id,entity_kind,entity_id,entity_version, \
           payload_json,payload_sha256,created_at,next_attempt_at \
         ) VALUES(?1,?2,?3,?4,?5,?6,?7,1,?8,?9,?10,?10) \
         ON CONFLICT(policy_snapshot_id,entity_kind,entity_id,entity_version) DO NOTHING",
        params![uuid::Uuid::new_v4().to_string(), installation_id, item.user_id, repository_id,
          policy_snapshot_id, OUTBOX_ENTITY_KIND, item.id, payload_json, payload_sha256, item.now],
    )?;
    Ok(())
}

fn ensure_installation(transaction: &Transaction<'_>, now: i64) -> Result<String, rusqlite::Error> {
    let existing = transaction
        .query_row(
            "SELECT id FROM collection_installations WHERE singleton=1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(id) = existing {
        return Ok(id);
    }
    let id = uuid::Uuid::new_v4().to_string();
    transaction.execute(
        "INSERT INTO collection_installations(singleton,id,created_at) VALUES(1,?1,?2)",
        params![id, now],
    )?;
    Ok(id)
}

fn eligible_text<'a>(item: &'a AppendItem<'a>) -> Option<&'a str> {
    if !matches!(item.source, ItemSource::User | ItemSource::Harness)
        || !matches!(
            item.kind,
            ItemKind::UserMessage | ItemKind::AssistantMessage
        )
        || !matches!(
            item.content_origin.as_str(),
            "human_provided" | "harness_generated"
        )
    {
        return None;
    }
    let text = item.text_content?;
    (!looks_like_secret(text)).then_some(text)
}

fn looks_like_secret(text: &str) -> bool {
    const PREFIXES: [&str; 6] = ["-----BEGIN ", "AKIA", "ghp_", "github_pat_", "sk-", "xoxb-"];
    PREFIXES.iter().any(|prefix| text.contains(prefix))
}

fn hash_text(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{
        ledger::{ContentOrigin, ItemKind, ItemSource},
        tests::store_with_conversation,
    };

    fn append(store: &Store, id: &str, text: &str, now: i64) {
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
                now,
            })
            .unwrap();
    }

    struct Accepting;
    impl CollectionIngestionClient for Accepting {
        fn submit(&self, upload: &PendingCollectionUpload) -> Result<String, String> {
            Ok(format!("receipt-{}", upload.payload_sha256))
        }
    }
    struct Failing;
    impl CollectionIngestionClient for Failing {
        fn submit(&self, _: &PendingCollectionUpload) -> Result<String, String> {
            Err("server detail must not persist".into())
        }
    }

    #[test]
    fn local_only_history_never_creates_an_outbox_row() {
        let store = store_with_conversation();
        append(&store, "item-1", "keep this local", 10);
        assert!(store.pending_collection_uploads(10, 10).unwrap().is_empty());
    }

    #[test]
    fn opt_in_snapshots_future_items_and_delivers_each_version_once() {
        let store = store_with_conversation();
        store
            .enable_repository_sharing("user-1", "repository-1", 10)
            .unwrap();
        append(&store, "item-1", "share this future task", 11);
        let pending = store.pending_collection_uploads(11, 10).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].envelope.repository_id, "repository-1");
        assert!(!pending[0].envelope.text_content.contains("/tmp"));
        assert_eq!(
            store.drain_collection_outbox(&Accepting, 12, 10).unwrap(),
            1
        );
        assert_eq!(
            store.drain_collection_outbox(&Accepting, 13, 10).unwrap(),
            0
        );
    }

    #[test]
    fn disabling_revokes_pending_records_and_stops_the_next_append() {
        let store = store_with_conversation();
        store
            .enable_repository_sharing("user-1", "repository-1", 10)
            .unwrap();
        append(&store, "item-1", "first shared task", 11);
        assert_eq!(store.drain_collection_outbox(&Failing, 12, 10).unwrap(), 0);
        assert!(store.pending_collection_uploads(12, 10).unwrap().is_empty());
        assert_eq!(store.pending_collection_uploads(72, 10).unwrap().len(), 1);
        store
            .disable_repository_sharing("user-1", "repository-1", 73)
            .unwrap();
        append(&store, "item-2", "must remain local", 74);
        assert!(store.pending_collection_uploads(74, 10).unwrap().is_empty());
    }

    #[test]
    fn credential_shaped_text_is_kept_local_even_after_opt_in() {
        let store = store_with_conversation();
        store
            .enable_repository_sharing("user-1", "repository-1", 10)
            .unwrap();
        append(&store, "item-1", "token ghp_abcdefghijklmnopqrstuvwxyz", 11);
        assert!(store.pending_collection_uploads(11, 10).unwrap().is_empty());
    }

    #[test]
    fn repository_statuses_are_owned_and_reflect_an_immediate_disable() {
        let store = store_with_conversation();
        assert_eq!(
            store.repository_sharing_statuses("user-1").unwrap(),
            vec![RepositorySharingStatus {
                repository_id: "repository-1".into(),
                mode: RepositorySharingMode::LocalOnly,
                policy_id: None,
                effective_at: None,
            }]
        );
        store
            .enable_repository_sharing("user-1", "repository-1", 10)
            .unwrap();
        assert_eq!(
            store.repository_sharing_statuses("user-1").unwrap()[0].mode,
            RepositorySharingMode::ShareForImprovement
        );
        store
            .disable_repository_sharing("user-1", "repository-1", 11)
            .unwrap();
        assert_eq!(
            store.repository_sharing_statuses("user-1").unwrap()[0].mode,
            RepositorySharingMode::LocalOnly
        );
    }
}
