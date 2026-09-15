use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{
    AppendItem, ItemMutation, LedgerError, MAX_CANONICAL_KEY_BYTES, MAX_PAYLOAD_BYTES,
    MAX_SEMANTIC_LABEL_BYTES, MAX_TEXT_BYTES,
};

pub fn validate_append_item(item: &AppendItem<'_>) -> Result<(), LedgerError> {
    if let Some(text) = item.text_content {
        if text.len() > MAX_TEXT_BYTES {
            return Err(LedgerError::TooLarge {
                field: "text_content",
                bytes: text.len(),
            });
        }
    }
    if let Some(payload) = item.payload_json {
        if payload.len() > MAX_PAYLOAD_BYTES {
            return Err(LedgerError::TooLarge {
                field: "payload_json",
                bytes: payload.len(),
            });
        }
    }
    Ok(())
}

#[derive(Debug)]
pub struct ExistingCurrentItem {
    pub(crate) id: String,
    pub(crate) sequence: i64,
    pub(crate) revision: i64,
    pub(crate) payload_sha256: String,
    pub(crate) turn_id: Option<String>,
    pub(crate) parent_item_id: Option<String>,
    pub(crate) source: String,
    pub(crate) kind: String,
    pub(crate) rowid: i64,
    pub(crate) text_content: Option<String>,
}

#[derive(Serialize)]
pub struct CanonicalItemPayload<'a> {
    pub(crate) source: &'a str,
    pub(crate) kind: &'a str,
    pub(crate) turn_id: Option<&'a str>,
    pub(crate) parent_item_id: Option<&'a str>,
    pub(crate) semantic_type: &'a str,
    pub(crate) normalized_status: Option<&'a str>,
    pub(crate) native_status: Option<&'a str>,
    pub(crate) content_origin: &'a str,
    pub(crate) rights_basis: &'a str,
    pub(crate) text_content: Option<&'a str>,
    pub(crate) payload: Option<Value>,
    pub(crate) recovered: bool,
    pub(crate) post_settlement: bool,
}

pub fn validate_item_mutation(mutation: &ItemMutation<'_>) -> Result<(), LedgerError> {
    if mutation.id.is_empty()
        || mutation.conversation_id.is_empty()
        || mutation.canonical_key.is_empty()
    {
        return Err(LedgerError::InvalidEvent(
            "current item identity fields must not be empty".into(),
        ));
    }
    if mutation.revision < 0 {
        return Err(LedgerError::InvalidEvent(
            "current item revision must be non-negative".into(),
        ));
    }
    validate_bounded_field(
        "canonical_key",
        mutation.canonical_key,
        MAX_CANONICAL_KEY_BYTES,
    )?;
    validate_bounded_field(
        "semantic_type",
        mutation.semantic_type,
        MAX_SEMANTIC_LABEL_BYTES,
    )?;
    validate_bounded_field(
        "rights_basis",
        mutation.rights_basis,
        MAX_SEMANTIC_LABEL_BYTES,
    )?;
    if mutation.semantic_type.is_empty() {
        return Err(LedgerError::InvalidEvent(
            "semantic_type must not be empty".into(),
        ));
    }
    for (field, value) in [
        ("normalized_status", mutation.normalized_status),
        ("native_status", mutation.native_status),
    ] {
        if let Some(value) = value {
            validate_bounded_field(field, value, MAX_SEMANTIC_LABEL_BYTES)?;
        }
    }
    if let Some(status) = mutation.normalized_status {
        if status.is_empty()
            || !status
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
        {
            return Err(LedgerError::InvalidEvent(
                "normalized_status must use lowercase ASCII words".into(),
            ));
        }
    }
    validate_bounded_optional("text_content", mutation.text_content, MAX_TEXT_BYTES)?;
    validate_bounded_optional("payload_json", mutation.payload_json, MAX_PAYLOAD_BYTES)?;
    if let Some(payload) = mutation.payload_json {
        serde_json::from_str::<Value>(payload).map_err(|error| {
            LedgerError::InvalidEvent(format!("payload_json is not valid JSON: {error}"))
        })?;
    }
    Ok(())
}

pub fn validate_bounded_optional(
    field: &'static str,
    value: Option<&str>,
    maximum: usize,
) -> Result<(), LedgerError> {
    if let Some(value) = value {
        validate_bounded_field(field, value, maximum)?;
    }
    Ok(())
}

pub fn validate_bounded_field(
    field: &'static str,
    value: &str,
    maximum: usize,
) -> Result<(), LedgerError> {
    if value.len() > maximum {
        return Err(LedgerError::TooLarge {
            field,
            bytes: value.len(),
        });
    }
    Ok(())
}

pub fn canonical_item_payload_hash(mutation: &ItemMutation<'_>) -> Result<String, LedgerError> {
    let payload = mutation
        .payload_json
        .map(serde_json::from_str::<Value>)
        .transpose()
        .map_err(|error| {
            LedgerError::InvalidEvent(format!("payload_json is not valid JSON: {error}"))
        })?
        .map(sort_json_value);
    let canonical = CanonicalItemPayload {
        source: mutation.source.as_str(),
        kind: mutation.kind.as_str(),
        turn_id: mutation.turn_id,
        parent_item_id: mutation.parent_item_id,
        semantic_type: mutation.semantic_type,
        normalized_status: mutation.normalized_status,
        native_status: mutation.native_status,
        content_origin: mutation.content_origin.as_str(),
        rights_basis: mutation.rights_basis,
        text_content: mutation.text_content,
        payload,
        recovered: mutation.recovered,
        post_settlement: mutation.post_settlement,
    };
    let bytes = serde_json::to_vec(&canonical).map_err(|error| {
        LedgerError::InvalidEvent(format!("could not canonicalize current item: {error}"))
    })?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

pub fn canonical_item_upsert_payload_hash(
    event: &crate::harness_host::protocol::ItemUpsertEvent,
) -> Result<String, LedgerError> {
    let value = serde_json::to_value(event).map_err(|error| {
        LedgerError::InvalidEvent(format!("could not canonicalize item upsert: {error}"))
    })?;
    let bytes = serde_json::to_vec(&sort_json_value(value)).map_err(|error| {
        LedgerError::InvalidEvent(format!("could not canonicalize item upsert: {error}"))
    })?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

pub fn sort_json_value(value: Value) -> Value {
    match value {
        Value::Array(values) => Value::Array(values.into_iter().map(sort_json_value).collect()),
        Value::Object(values) => {
            let mut entries = values.into_iter().collect::<Vec<_>>();
            entries.sort_unstable_by(|left, right| left.0.cmp(&right.0));
            Value::Object(
                entries
                    .into_iter()
                    .map(|(key, value)| (key, sort_json_value(value)))
                    .collect(),
            )
        }
        scalar => scalar,
    }
}
