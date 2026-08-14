//! Open semantic content blocks over a closed, validated storage union.
//!
//! Vendor semantic types and relations are intentionally stored as open text.
//! Rust remains authoritative for where bytes live, how targets are validated,
//! and whether one monotonic revision may replace another.

use std::path::{Component, Path};

use rusqlite::{params, params_from_iter, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    content_hash, recompute_output_disposition, sort_json_value, LedgerError, LedgerItem, Store,
    MAX_PAYLOAD_BYTES, MAX_SEMANTIC_LABEL_BYTES, MAX_TEXT_BYTES,
};

const MAX_LABEL_BYTES: usize = 512;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum SafeTarget {
    File {
        path: String,
    },
    Url {
        url: String,
    },
    Source {
        path: String,
        line: u32,
        column: Option<u32>,
    },
    Unavailable,
}

#[derive(Debug, Clone)]
pub(crate) enum ContentBlockStorage<'a> {
    InlineText(&'a str),
    InlineJson(&'a str),
    PendingArtifact(&'a str),
    Artifact(&'a str),
    Reference(SafeTarget),
}

#[derive(Debug, Clone)]
pub(crate) struct ContentBlockMutation<'a> {
    pub id: &'a str,
    pub user_id: &'a str,
    pub conversation_item_id: &'a str,
    pub block_key: &'a str,
    pub ordinal: i64,
    pub content_model_version: i64,
    pub semantic_type: &'a str,
    pub relation: Option<&'a str>,
    pub label: Option<&'a str>,
    pub media_type: Option<&'a str>,
    pub revision: i64,
    pub storage: ContentBlockStorage<'a>,
    pub metadata_json: Option<&'a str>,
    pub complete: bool,
    pub now: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BlockUpsertResult {
    Inserted,
    Updated,
    Duplicate,
    Stale,
    ConflictKeptCurrent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum LedgerContentBlockStorage {
    InlineText {
        text: String,
    },
    InlineJson {
        value: Value,
    },
    Artifact {
        #[serde(rename = "artifactId")]
        artifact_id: String,
    },
    Reference {
        target: SafeTarget,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LedgerContentBlock {
    pub id: String,
    pub block_key: String,
    pub ordinal: i64,
    pub content_model_version: i64,
    pub semantic_type: String,
    pub relation: Option<String>,
    pub label: Option<String>,
    pub media_type: Option<String>,
    pub revision: i64,
    pub storage: LedgerContentBlockStorage,
    pub metadata: Option<Value>,
    pub complete: bool,
    pub content_sha256: Option<String>,
    pub byte_count: Option<i64>,
}

#[derive(Debug)]
struct PreparedBlock {
    storage_kind: &'static str,
    inline_text: Option<String>,
    inline_json: Option<String>,
    reference_json: Option<String>,
    artifact_id: Option<String>,
    pending_artifact_stream_key: Option<String>,
    metadata_json: Option<String>,
    content_sha256: Option<String>,
    byte_count: Option<i64>,
}

#[derive(Debug)]
struct ExistingBlock {
    id: String,
    ordinal: i64,
    revision: i64,
    content_model_version: i64,
    semantic_type: String,
    relation: Option<String>,
    label: Option<String>,
    media_type: Option<String>,
    storage_kind: String,
    inline_text: Option<String>,
    inline_json: Option<String>,
    reference_json: Option<String>,
    artifact_id: Option<String>,
    pending_artifact_stream_key: Option<String>,
    metadata_json: Option<String>,
    complete: bool,
    content_sha256: Option<String>,
    byte_count: Option<i64>,
}

impl Store {
    pub(crate) fn upsert_content_block(
        &self,
        mutation: ContentBlockMutation<'_>,
    ) -> Result<BlockUpsertResult, LedgerError> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = upsert_content_block_in_transaction(&transaction, &mutation)?;
        let turn_id: Option<String> = transaction
            .query_row(
                "SELECT turn_id FROM conversation_items WHERE id=?1",
                [mutation.conversation_item_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(turn_id) = turn_id.as_deref() {
            recompute_output_disposition(&transaction, turn_id)?;
        }
        transaction.commit()?;
        Ok(result)
    }

    pub(crate) fn content_blocks_page(
        &self,
        user_id: &str,
        item_id: &str,
        after_ordinal: i64,
        limit: i64,
    ) -> Result<(Vec<LedgerContentBlock>, bool), LedgerError> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| LedgerError::Database("workspace store lock poisoned".into()))?;
        let limit = limit.clamp(1, 64);
        let mut statement = guard.prepare(
            "SELECT block.id,block.block_key,block.ordinal,block.content_model_version, \
                    block.semantic_type,block.relation,block.label,block.media_type,block.revision, \
                    block.storage_kind,block.inline_text,block.inline_json,block.reference_json, \
                    block.artifact_id,block.metadata_json,block.complete,block.content_sha256,block.byte_count \
             FROM conversation_item_content_blocks AS block \
             JOIN conversation_items AS item ON item.id=block.conversation_item_id \
             WHERE block.conversation_item_id=?1 AND item.user_id=?2 AND item.deleted_at IS NULL \
               AND block.ordinal>?3 \
             ORDER BY block.ordinal,block.id LIMIT ?4",
        )?;
        let mut blocks = statement
            .query_map(params![item_id, user_id, after_ordinal, limit + 1], |row| {
                decode_content_block(row, 0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let has_more = blocks.len() > limit as usize;
        blocks.truncate(limit as usize);
        Ok((blocks, has_more))
    }
}

pub(super) fn upsert_content_block_in_transaction(
    transaction: &rusqlite::Transaction<'_>,
    mutation: &ContentBlockMutation<'_>,
) -> Result<BlockUpsertResult, LedgerError> {
    validate_mutation(mutation)?;
    let (conversation_id, owner, turn_id): (String, String, Option<String>) = transaction
        .query_row(
            "SELECT item.conversation_id,item.user_id,item.turn_id \
                 FROM conversation_items AS item \
                 WHERE item.id=?1 AND item.deleted_at IS NULL",
            [mutation.conversation_item_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| LedgerError::InvalidEvent("content block owner item is missing".into()))?;
    if owner != mutation.user_id {
        return Err(LedgerError::NotOwned);
    }
    let prepared = prepare_block(transaction, mutation)?;
    let existing = read_existing_block(
        transaction,
        mutation.conversation_item_id,
        mutation.block_key,
    )?;
    let result = match existing {
        None => {
            transaction.execute(
                    "INSERT INTO conversation_item_content_blocks( \
                       id,user_id,conversation_item_id,block_key,ordinal,content_model_version, \
                       semantic_type,relation,label,media_type,revision,storage_kind,inline_text, \
                       inline_json,reference_json,artifact_id,pending_artifact_stream_key,metadata_json,complete,content_sha256, \
                       byte_count,created_at,updated_at \
                     ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?22)",
                    params![
                        mutation.id,
                        mutation.user_id,
                        mutation.conversation_item_id,
                        mutation.block_key,
                        mutation.ordinal,
                        mutation.content_model_version,
                        mutation.semantic_type,
                        mutation.relation,
                        mutation.label,
                        mutation.media_type,
                        mutation.revision,
                        prepared.storage_kind,
                        prepared.inline_text,
                        prepared.inline_json,
                        prepared.reference_json,
                        prepared.artifact_id,
                        prepared.pending_artifact_stream_key,
                        prepared.metadata_json,
                        mutation.complete as i64,
                        prepared.content_sha256,
                        prepared.byte_count,
                        mutation.now,
                    ],
                )?;
            replace_artifact_link(transaction, mutation)?;
            BlockUpsertResult::Inserted
        }
        Some(existing) if mutation.revision < existing.revision => BlockUpsertResult::Stale,
        Some(existing) if mutation.revision == existing.revision => {
            if same_payload(&existing, mutation, &prepared) {
                BlockUpsertResult::Duplicate
            } else {
                if let Some(turn_id) = turn_id.as_deref() {
                    transaction.execute(
                            "UPDATE conversation_turns SET integrity_state='incomplete', \
                               integrity_code='content_block_conflict',entity_version=entity_version+1 \
                             WHERE id=?1 AND conversation_id=?2",
                            params![turn_id, conversation_id],
                        )?;
                }
                BlockUpsertResult::ConflictKeptCurrent
            }
        }
        Some(existing) => {
            if existing.id != mutation.id || existing.ordinal != mutation.ordinal {
                return Err(LedgerError::InvalidEvent(
                    "higher content block revision changed immutable identity".into(),
                ));
            }
            if prepared.pending_artifact_stream_key.is_some()
                && existing.storage_kind == "artifact"
                && existing.artifact_id.is_some()
            {
                // Keep the last committed object readable until its replacement
                // finalizes. The pending stream is durable intent, so a crash
                // between item upsert and content.open cannot erase good bytes.
                transaction.execute(
                    "UPDATE conversation_item_content_blocks SET \
                       content_model_version=?1,semantic_type=?2,relation=?3,label=?4,media_type=?5, \
                       revision=?6,pending_artifact_stream_key=?7,metadata_json=?8,updated_at=?9 \
                     WHERE id=?10 AND conversation_item_id=?11",
                    params![
                        mutation.content_model_version,
                        mutation.semantic_type,
                        mutation.relation,
                        mutation.label,
                        mutation.media_type,
                        mutation.revision,
                        prepared.pending_artifact_stream_key,
                        prepared.metadata_json,
                        mutation.now,
                        mutation.id,
                        mutation.conversation_item_id,
                    ],
                )?;
            } else {
                transaction.execute(
                    "UPDATE conversation_item_content_blocks SET \
                       content_model_version=?1,semantic_type=?2,relation=?3,label=?4,media_type=?5, \
                       revision=?6,storage_kind=?7,inline_text=?8,inline_json=?9,reference_json=?10, \
                       artifact_id=?11,pending_artifact_stream_key=?12,metadata_json=?13,complete=?14,content_sha256=?15,byte_count=?16, \
                       updated_at=?17 WHERE id=?18 AND conversation_item_id=?19",
                    params![
                        mutation.content_model_version,
                        mutation.semantic_type,
                        mutation.relation,
                        mutation.label,
                        mutation.media_type,
                        mutation.revision,
                        prepared.storage_kind,
                        prepared.inline_text,
                        prepared.inline_json,
                        prepared.reference_json,
                        prepared.artifact_id,
                        prepared.pending_artifact_stream_key,
                        prepared.metadata_json,
                        mutation.complete as i64,
                        prepared.content_sha256,
                        prepared.byte_count,
                        mutation.now,
                        mutation.id,
                        mutation.conversation_item_id,
                    ],
                )?;
            }
            replace_artifact_link(transaction, mutation)?;
            BlockUpsertResult::Updated
        }
    };
    Ok(result)
}

pub(crate) fn finalize_pending_block_in_transaction(
    transaction: &rusqlite::Transaction<'_>,
    mutation: &ContentBlockMutation<'_>,
    artifact_stream_key: &str,
) -> Result<BlockUpsertResult, LedgerError> {
    validate_mutation(mutation)?;
    let owner: String = transaction
        .query_row(
            "SELECT user_id FROM conversation_items WHERE id=?1 AND deleted_at IS NULL",
            [mutation.conversation_item_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| LedgerError::InvalidEvent("content block owner item is missing".into()))?;
    if owner != mutation.user_id {
        return Err(LedgerError::NotOwned);
    }
    let prepared = prepare_block(transaction, mutation)?;
    let existing = read_existing_block(
        transaction,
        mutation.conversation_item_id,
        mutation.block_key,
    )?
    .ok_or_else(|| LedgerError::InvalidEvent("artifact placeholder is missing".into()))?;
    if existing.id != mutation.id
        || existing.ordinal != mutation.ordinal
        || existing.revision != mutation.revision
    {
        return Err(LedgerError::InvalidEvent(
            "artifact finalization changed immutable block identity".into(),
        ));
    }
    if existing.pending_artifact_stream_key.is_none()
        && same_payload(&existing, mutation, &prepared)
    {
        return Ok(BlockUpsertResult::Duplicate);
    }
    if existing.storage_kind != "artifact"
        || existing.pending_artifact_stream_key.as_deref() != Some(artifact_stream_key)
    {
        return Err(LedgerError::InvalidEvent(
            "artifact block is not awaiting finalization".into(),
        ));
    }
    transaction.execute(
        "UPDATE conversation_item_content_blocks SET \
           content_model_version=?1,semantic_type=?2,relation=?3,label=?4,media_type=?5, \
           storage_kind=?6,inline_text=?7,inline_json=?8,reference_json=?9,artifact_id=?10, \
           pending_artifact_stream_key=NULL,metadata_json=?11,complete=?12,content_sha256=?13,byte_count=?14,updated_at=?15 \
         WHERE id=?16 AND conversation_item_id=?17",
        params![
            mutation.content_model_version,
            mutation.semantic_type,
            mutation.relation,
            mutation.label,
            mutation.media_type,
            prepared.storage_kind,
            prepared.inline_text,
            prepared.inline_json,
            prepared.reference_json,
            prepared.artifact_id,
            prepared.metadata_json,
            mutation.complete as i64,
            prepared.content_sha256,
            prepared.byte_count,
            mutation.now,
            mutation.id,
            mutation.conversation_item_id,
        ],
    )?;
    synchronize_artifact_links(transaction, mutation.conversation_item_id, mutation.now)?;
    Ok(BlockUpsertResult::Updated)
}

fn validate_mutation(mutation: &ContentBlockMutation<'_>) -> Result<(), LedgerError> {
    if mutation.id.is_empty()
        || mutation.conversation_item_id.is_empty()
        || mutation.block_key.is_empty()
        || mutation.semantic_type.is_empty()
    {
        return Err(LedgerError::InvalidEvent(
            "content block identity fields must not be empty".into(),
        ));
    }
    if mutation.ordinal < 0 || mutation.revision < 0 || mutation.content_model_version <= 0 {
        return Err(LedgerError::InvalidEvent(
            "content block ordinal, revision, or model version is invalid".into(),
        ));
    }
    bounded("block_key", mutation.block_key, MAX_SEMANTIC_LABEL_BYTES)?;
    bounded(
        "semantic_type",
        mutation.semantic_type,
        MAX_SEMANTIC_LABEL_BYTES,
    )?;
    for (field, value, maximum) in [
        ("relation", mutation.relation, MAX_SEMANTIC_LABEL_BYTES),
        ("label", mutation.label, MAX_LABEL_BYTES),
        ("media_type", mutation.media_type, MAX_SEMANTIC_LABEL_BYTES),
        ("metadata_json", mutation.metadata_json, MAX_PAYLOAD_BYTES),
    ] {
        if let Some(value) = value {
            bounded(field, value, maximum)?;
        }
    }
    if let Some(metadata) = mutation.metadata_json {
        let value: Value = serde_json::from_str(metadata).map_err(|error| {
            LedgerError::InvalidEvent(format!("content block metadata is invalid JSON: {error}"))
        })?;
        if !value.is_object() {
            return Err(LedgerError::InvalidEvent(
                "content block metadata must be a JSON object".into(),
            ));
        }
    }
    Ok(())
}

fn bounded(field: &'static str, value: &str, maximum: usize) -> Result<(), LedgerError> {
    if value.len() > maximum {
        return Err(LedgerError::TooLarge {
            field,
            bytes: value.len(),
        });
    }
    Ok(())
}

fn prepare_block(
    transaction: &rusqlite::Transaction<'_>,
    mutation: &ContentBlockMutation<'_>,
) -> Result<PreparedBlock, LedgerError> {
    let metadata_json = mutation.metadata_json.map(canonical_json).transpose()?;
    match &mutation.storage {
        ContentBlockStorage::InlineText(text) => {
            bounded("inline_text", text, MAX_TEXT_BYTES)?;
            Ok(PreparedBlock {
                storage_kind: "inline_text",
                inline_text: Some((*text).into()),
                inline_json: None,
                reference_json: None,
                artifact_id: None,
                pending_artifact_stream_key: None,
                metadata_json,
                content_sha256: Some(content_hash(text)),
                byte_count: Some(text.len() as i64),
            })
        }
        ContentBlockStorage::InlineJson(json) => {
            bounded("inline_json", json, MAX_PAYLOAD_BYTES)?;
            let canonical = canonical_json(json)?;
            Ok(PreparedBlock {
                storage_kind: "inline_json",
                inline_text: None,
                inline_json: Some(canonical.clone()),
                reference_json: None,
                artifact_id: None,
                pending_artifact_stream_key: None,
                metadata_json,
                content_sha256: Some(content_hash(&canonical)),
                byte_count: Some(canonical.len() as i64),
            })
        }
        ContentBlockStorage::Reference(target) => {
            validate_safe_target(target)?;
            let canonical = serde_json::to_string(target).map_err(|error| {
                LedgerError::InvalidEvent(format!("could not encode safe target: {error}"))
            })?;
            Ok(PreparedBlock {
                storage_kind: "reference",
                inline_text: None,
                inline_json: None,
                reference_json: Some(canonical.clone()),
                artifact_id: None,
                pending_artifact_stream_key: None,
                metadata_json,
                content_sha256: Some(content_hash(&canonical)),
                byte_count: Some(canonical.len() as i64),
            })
        }
        ContentBlockStorage::PendingArtifact(artifact_stream_key) => {
            if mutation.complete || artifact_stream_key.is_empty() {
                return Err(LedgerError::InvalidEvent(
                    "pending artifact block is invalid".into(),
                ));
            }
            Ok(PreparedBlock {
                storage_kind: "artifact",
                inline_text: None,
                inline_json: None,
                reference_json: None,
                artifact_id: None,
                pending_artifact_stream_key: Some((*artifact_stream_key).into()),
                metadata_json,
                content_sha256: None,
                byte_count: None,
            })
        }
        ContentBlockStorage::Artifact(artifact_id) => {
            let artifact: Option<(String, i64)> = transaction
                .query_row(
                    "SELECT sha256,byte_count FROM artifact_objects \
                     WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
                    params![artifact_id, mutation.user_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let (sha256, byte_count) = artifact.ok_or_else(|| {
                LedgerError::InvalidEvent("content block artifact is missing or unavailable".into())
            })?;
            Ok(PreparedBlock {
                storage_kind: "artifact",
                inline_text: None,
                inline_json: None,
                reference_json: None,
                artifact_id: Some((*artifact_id).into()),
                pending_artifact_stream_key: None,
                metadata_json,
                content_sha256: Some(sha256),
                byte_count: Some(byte_count),
            })
        }
    }
}

fn canonical_json(json: &str) -> Result<String, LedgerError> {
    let value = serde_json::from_str::<Value>(json)
        .map(sort_json_value)
        .map_err(|error| LedgerError::InvalidEvent(format!("invalid JSON content: {error}")))?;
    serde_json::to_string(&value).map_err(|error| {
        LedgerError::InvalidEvent(format!("could not encode JSON content: {error}"))
    })
}

fn validate_safe_target(target: &SafeTarget) -> Result<(), LedgerError> {
    match target {
        SafeTarget::File { path } => validate_relative_path(path),
        SafeTarget::Source { path, line, column } => {
            validate_relative_path(path)?;
            if *line == 0 || column == &Some(0) {
                return Err(LedgerError::InvalidEvent(
                    "source target line and column are one-based".into(),
                ));
            }
            Ok(())
        }
        SafeTarget::Url { url } => {
            let parsed = reqwest::Url::parse(url)
                .map_err(|_| LedgerError::InvalidEvent("reference URL is invalid".into()))?;
            if !matches!(parsed.scheme(), "http" | "https")
                || !parsed.username().is_empty()
                || parsed.password().is_some()
                || parsed.query().is_some()
                || parsed.fragment().is_some()
                || parsed.host_str().is_none()
            {
                return Err(LedgerError::InvalidEvent(
                    "reference URL contains an unsafe component".into(),
                ));
            }
            Ok(())
        }
        SafeTarget::Unavailable => Ok(()),
    }
}

fn validate_relative_path(path: &str) -> Result<(), LedgerError> {
    if path.is_empty() || path.contains('\0') {
        return Err(LedgerError::InvalidEvent(
            "reference path is empty or invalid".into(),
        ));
    }
    let path = Path::new(path);
    if path.is_absolute()
        || path.components().any(|component| {
            matches!(
                component,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(LedgerError::InvalidEvent(
            "reference path must stay inside the worktree".into(),
        ));
    }
    Ok(())
}

fn read_existing_block(
    transaction: &rusqlite::Transaction<'_>,
    item_id: &str,
    block_key: &str,
) -> Result<Option<ExistingBlock>, LedgerError> {
    transaction
        .query_row(
            "SELECT id,ordinal,revision,content_model_version,semantic_type,relation,label,media_type, \
                    storage_kind,inline_text,inline_json,reference_json,artifact_id,metadata_json, \
                    pending_artifact_stream_key,complete,content_sha256,byte_count \
             FROM conversation_item_content_blocks \
             WHERE conversation_item_id=?1 AND block_key=?2",
            params![item_id, block_key],
            |row| {
                Ok(ExistingBlock {
                    id: row.get(0)?,
                    ordinal: row.get(1)?,
                    revision: row.get(2)?,
                    content_model_version: row.get(3)?,
                    semantic_type: row.get(4)?,
                    relation: row.get(5)?,
                    label: row.get(6)?,
                    media_type: row.get(7)?,
                    storage_kind: row.get(8)?,
                    inline_text: row.get(9)?,
                    inline_json: row.get(10)?,
                    reference_json: row.get(11)?,
                    artifact_id: row.get(12)?,
                    metadata_json: row.get(13)?,
                    pending_artifact_stream_key: row.get(14)?,
                    complete: row.get::<_, i64>(15)? == 1,
                    content_sha256: row.get(16)?,
                    byte_count: row.get(17)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
}

fn same_payload(
    existing: &ExistingBlock,
    mutation: &ContentBlockMutation<'_>,
    prepared: &PreparedBlock,
) -> bool {
    let identity_matches = existing.ordinal == mutation.ordinal
        && existing.content_model_version == mutation.content_model_version
        && existing.semantic_type == mutation.semantic_type
        && existing.relation.as_deref() == mutation.relation
        && existing.label.as_deref() == mutation.label
        && existing.media_type.as_deref() == mutation.media_type
        && existing.metadata_json == prepared.metadata_json;
    if !identity_matches {
        return false;
    }
    if prepared.storage_kind == "artifact" && prepared.artifact_id.is_none() && !mutation.complete {
        return existing.storage_kind == "artifact"
            && existing
                .pending_artifact_stream_key
                .as_deref()
                .is_none_or(|stream_key| {
                    Some(stream_key) == prepared.pending_artifact_stream_key.as_deref()
                });
    }
    existing.storage_kind == prepared.storage_kind
        && existing.inline_text == prepared.inline_text
        && existing.inline_json == prepared.inline_json
        && existing.reference_json == prepared.reference_json
        && existing.artifact_id == prepared.artifact_id
        && existing.pending_artifact_stream_key == prepared.pending_artifact_stream_key
        && existing.complete == mutation.complete
        && existing.content_sha256 == prepared.content_sha256
        && existing.byte_count == prepared.byte_count
}

fn replace_artifact_link(
    transaction: &rusqlite::Transaction<'_>,
    mutation: &ContentBlockMutation<'_>,
) -> Result<(), LedgerError> {
    synchronize_artifact_links(transaction, mutation.conversation_item_id, mutation.now)
}

pub(super) fn synchronize_artifact_links(
    transaction: &rusqlite::Transaction<'_>,
    conversation_item_id: &str,
    now: i64,
) -> Result<(), LedgerError> {
    transaction.execute(
        "DELETE FROM conversation_item_artifacts \
         WHERE conversation_item_id=?1 \
           AND (id LIKE 'content-block:%' OR id LIKE 'content-object:%') \
           AND NOT EXISTS( \
             SELECT 1 FROM conversation_item_content_blocks AS block \
             WHERE block.conversation_item_id=?1 \
               AND block.artifact_id=conversation_item_artifacts.artifact_id \
           )",
        [conversation_item_id],
    )?;
    let mut statement = transaction.prepare(
        "SELECT DISTINCT artifact_id FROM conversation_item_content_blocks \
         WHERE conversation_item_id=?1 AND artifact_id IS NOT NULL",
    )?;
    let artifact_ids = statement
        .query_map([conversation_item_id], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);
    for artifact_id in artifact_ids {
        let link_id = format!(
            "content-object:{}",
            content_hash(&format!("{conversation_item_id}:{artifact_id}"))
        );
        transaction.execute(
            "INSERT OR IGNORE INTO conversation_item_artifacts( \
               id,conversation_item_id,artifact_id,relation,created_at \
             ) VALUES(?1,?2,?3,'other',?4)",
            params![link_id, conversation_item_id, artifact_id, now],
        )?;
    }
    Ok(())
}

pub(super) fn attach_content_blocks(
    connection: &rusqlite::Connection,
    items: &mut [LedgerItem],
) -> Result<(), LedgerError> {
    const MAX_BLOCKS_PER_ITEM: i64 = 64;
    let item_indexes = items
        .iter()
        .enumerate()
        .map(|(index, item)| (item.id.clone(), index))
        .collect::<std::collections::HashMap<_, _>>();
    let ids = item_indexes.keys().map(String::as_str).collect::<Vec<_>>();
    for chunk in ids.chunks(400) {
        let placeholders = std::iter::repeat_n("?", chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT conversation_item_id,id,block_key,ordinal,content_model_version,semantic_type, \
                    relation,label,media_type,revision,storage_kind,inline_text,inline_json, \
                    reference_json,artifact_id,metadata_json,complete,content_sha256,byte_count, \
                    total_blocks \
             FROM ( \
               SELECT conversation_item_content_blocks.*, \
                      COUNT(*) OVER (PARTITION BY conversation_item_id) AS total_blocks, \
                      ROW_NUMBER() OVER (PARTITION BY conversation_item_id ORDER BY ordinal,id) AS block_number \
               FROM conversation_item_content_blocks \
               WHERE conversation_item_id IN ({placeholders}) \
             ) \
             WHERE block_number <= {MAX_BLOCKS_PER_ITEM} \
             ORDER BY conversation_item_id,ordinal,id"
        );
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map(params_from_iter(chunk.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(19)?,
                decode_content_block(row, 1)?,
            ))
        })?;
        for row in rows {
            let (item_id, total_blocks, block) = row?;
            if let Some(index) = item_indexes.get(item_id.as_str()) {
                items[*index].content_blocks.push(block);
                items[*index].content_blocks_truncated = total_blocks > MAX_BLOCKS_PER_ITEM;
            }
        }
    }
    Ok(())
}

fn decode_content_block(
    row: &rusqlite::Row<'_>,
    start: usize,
) -> rusqlite::Result<LedgerContentBlock> {
    let storage_kind: String = row.get(start + 9)?;
    let storage = match storage_kind.as_str() {
        "inline_text" => LedgerContentBlockStorage::InlineText {
            text: row.get(start + 10)?,
        },
        "inline_json" => LedgerContentBlockStorage::InlineJson {
            value: parse_json_column(row.get::<_, String>(start + 11)?)?,
        },
        "artifact" => match row.get::<_, Option<String>>(start + 13)? {
            Some(artifact_id) => LedgerContentBlockStorage::Artifact { artifact_id },
            None => LedgerContentBlockStorage::Reference {
                target: SafeTarget::Unavailable,
            },
        },
        "reference" => LedgerContentBlockStorage::Reference {
            target: parse_json_column(row.get::<_, String>(start + 12)?)?,
        },
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    Ok(LedgerContentBlock {
        id: row.get(start)?,
        block_key: row.get(start + 1)?,
        ordinal: row.get(start + 2)?,
        content_model_version: row.get(start + 3)?,
        semantic_type: row.get(start + 4)?,
        relation: row.get(start + 5)?,
        label: row.get(start + 6)?,
        media_type: row.get(start + 7)?,
        revision: row.get(start + 8)?,
        storage,
        metadata: row
            .get::<_, Option<String>>(start + 14)?
            .map(parse_json_column)
            .transpose()?,
        complete: row.get::<_, i64>(start + 15)? == 1,
        content_sha256: row.get(start + 16)?,
        byte_count: row.get(start + 17)?,
    })
}

fn parse_json_column<T: serde::de::DeserializeOwned>(json: String) -> rusqlite::Result<T> {
    serde_json::from_str(&json).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
    })
}
