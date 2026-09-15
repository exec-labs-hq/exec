use std::path::{Component, Path};

use rusqlite::{params, OptionalExtension};
use serde_json::Value;

use super::super::{
    content_hash, sort_json_value, LedgerError, MAX_PAYLOAD_BYTES, MAX_SEMANTIC_LABEL_BYTES,
    MAX_TEXT_BYTES,
};
use super::types::{
    ContentBlockMutation, ContentBlockStorage, PreparedBlock, SafeTarget, MAX_LABEL_BYTES,
};

pub fn validate_mutation(mutation: &ContentBlockMutation<'_>) -> Result<(), LedgerError> {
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

pub fn prepare_block(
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
            let parsed = url::Url::parse(url)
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
