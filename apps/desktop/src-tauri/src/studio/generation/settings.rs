//! The project's saved media choice, read through the recorded Host `generation.settings`
//! (contracts 13.2, SL10). A serialized read: it never writes the document.

use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::catalog::{valid_catalog_kind, PersonChips, Saved};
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
    let (saved, _) = saved_for_kind(state, project, "image", deadline).await?;
    Ok(saved)
}

pub(crate) async fn saved_for_kind(
    state: &Arc<StudioState>,
    project: &Arc<Project>,
    kind: &str,
    deadline: Deadline,
) -> Result<(Saved, PersonChips), ServiceError> {
    if !valid_catalog_kind(kind) {
        return Err(errors::invalid());
    }
    let args = if kind == "image" {
        json!({"projectId": project.id})
    } else {
        json!({"projectId": project.id, "kind": kind})
    };
    let reply =
        crate::studio::commands::call(state, project, "generation.settings", args, deadline)
            .await?;
    parse_for_kind(kind, &reply)
}

/// 1..=256 UTF-16 code units, the Host `text` schema's bound.
fn text(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|text| (1..=256).contains(&text.encode_utf16().count()))
}

fn valid_scalar(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| (1..=500).contains(&s.encode_utf16().count()))
        || value.as_f64().is_some_and(f64::is_finite)
        || value.is_boolean()
}

fn parse_scalar_map(value: Option<&Value>) -> Result<Map<String, Value>, ServiceError> {
    let mut out = Map::new();
    let Some(raw) = value else {
        return Ok(out);
    };
    let obj = raw.as_object().ok_or_else(errors::unavailable)?;
    if obj.len() > 32 {
        return Err(errors::unavailable());
    }
    for (key, val) in obj {
        if key.is_empty() || key.len() > 64 || !valid_scalar(val) {
            return Err(errors::unavailable());
        }
        out.insert(key.clone(), val.clone());
    }
    Ok(out)
}

/// Strict image-only parser exercised by `begin_settings_tests` (`quarantine_pure_tests.rs`).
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

/// Per-kind parser supporting optional `personModel`, `personParams`, and `setByPerson`.
pub(crate) fn parse_for_kind(
    kind: &str,
    reply: &Value,
) -> Result<(Saved, PersonChips), ServiceError> {
    let object = reply.as_object().ok_or_else(errors::unavailable)?;
    if object.keys().any(|key| {
        !matches!(
            key.as_str(),
            "model" | "params" | "personModel" | "personParams" | "setByPerson"
        )
    }) {
        return Err(errors::unavailable());
    }
    let model = match object.get("model") {
        None => None,
        Some(v) => Some(text(v).ok_or_else(errors::unavailable)?.to_owned()),
    };
    let params = if kind == "image" {
        let mut clean = json!({});
        if let Some(m) = &model {
            clean["model"] = json!(m);
        }
        if let Some(p) = object.get("params") {
            clean["params"] = p.clone();
        }
        parse(&clean)?.params
    } else {
        parse_scalar_map(object.get("params"))?
    };
    let person_model = match object.get("personModel") {
        None => None,
        Some(v) => Some(text(v).ok_or_else(errors::unavailable)?.to_owned()),
    };
    let person_params = parse_scalar_map(object.get("personParams"))?;
    let mut set_by_person = Vec::new();
    if let Some(raw_set) = object.get("setByPerson") {
        let arr = raw_set.as_array().ok_or_else(errors::unavailable)?;
        if arr.len() > 32 {
            return Err(errors::unavailable());
        }
        for item in arr {
            let k = item.as_str().ok_or_else(errors::unavailable)?;
            if k.is_empty() || k.len() > 64 {
                return Err(errors::unavailable());
            }
            set_by_person.push(k.to_owned());
        }
    }
    Ok((
        Saved { model, params },
        PersonChips {
            model: person_model,
            params: person_params,
            set_by_person,
        },
    ))
}
