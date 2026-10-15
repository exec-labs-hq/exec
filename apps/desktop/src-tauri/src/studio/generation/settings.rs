//! The project's saved image choice, read through the recorded Host `generation.settings`
//! (contracts 13.2). A serialized read: it never writes the document.

use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::catalog::Saved;
use crate::studio::{
    deadline::Deadline,
    host::errors,
    state::{Project, StudioState},
};

const TEXT_KEYS: [&str; 3] = ["resolution", "aspect_ratio", "quality"];
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

pub(crate) async fn saved(
    state: &Arc<StudioState>,
    project: &Arc<Project>,
    deadline: Deadline,
) -> Result<Saved, ServiceError> {
    let reply = crate::studio::commands::call(
        state,
        project,
        "generation.settings",
        json!({"projectId":project.id}),
        deadline,
    )
    .await?;
    parse(&reply)
}

/// 1..=256 UTF-16 code units, the Host `text` schema's bound (not bytes, not scalar values).
fn text(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|text| (1..=256).contains(&text.encode_utf16().count()))
}

/// Exactly `{model?, params?: {resolution?, aspect_ratio?, quality?, seed?}}`: string fields
/// of 1..=256 UTF-16 code units and a safe-integer seed. Anything else is a refusal, never a default.
pub(crate) fn parse(reply: &Value) -> Result<Saved, ServiceError> {
    let object = reply.as_object().ok_or_else(errors::unavailable)?;
    if object.keys().any(|key| key != "model" && key != "params") {
        return Err(errors::unavailable());
    }
    let model = match object.get("model") {
        None => None,
        Some(value) => Some(text(value).ok_or_else(errors::unavailable)?.to_owned()),
    };
    let mut params = Map::new();
    if let Some(value) = object.get("params") {
        let saved = value.as_object().ok_or_else(errors::unavailable)?;
        for (key, value) in saved {
            let valid = if TEXT_KEYS.contains(&key.as_str()) {
                text(value).is_some()
            } else if key == "seed" {
                value
                    .as_i64()
                    .is_some_and(|seed| (-MAX_SAFE_INTEGER..=MAX_SAFE_INTEGER).contains(&seed))
            } else {
                false
            };
            if !valid {
                return Err(errors::unavailable());
            }
            params.insert(key.clone(), value.clone());
        }
    }
    Ok(Saved { model, params })
}
