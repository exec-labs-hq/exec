//! Strict argument validation and routing for `video_timeline_read`, `video_timeline_edit`, and `video_motion_write`.
use std::collections::BTreeSet;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::{plan, Call, Output, Plan};
use crate::studio::{host::errors, video::commands::timeline::validate_timeline_ops};

const MAX_TIMELINE_READ_LIMIT: u64 = 400;
const MAX_MOTION_WIRE_HTML_BYTES: usize = 262_144;
const MAX_MOTION_PARAM_DEFS: usize = 64;

fn non_negative_frame(
    arguments: &Map<String, Value>,
    key: &str,
) -> Result<Option<u64>, ServiceError> {
    match arguments.get(key) {
        None => Ok(None),
        Some(value) => value.as_u64().map(Some).ok_or_else(errors::invalid),
    }
}

fn bounded_str<'a>(
    arguments: &'a Map<String, Value>,
    key: &str,
    max_bytes: usize,
) -> Result<Option<&'a str>, ServiceError> {
    match arguments.get(key) {
        None => Ok(None),
        Some(Value::String(s)) if !s.is_empty() && s.len() <= max_bytes => Ok(Some(s.as_str())),
        Some(_) => Err(errors::invalid()),
    }
}

fn contains_forbidden_key(value: &Value) -> bool {
    match value {
        Value::Object(map) => map.iter().any(|(k, child)| {
            matches!(k.as_str(), "path" | "url") || contains_forbidden_key(child)
        }),
        Value::Array(items) => items.iter().any(contains_forbidden_key),
        _ => false,
    }
}

pub(super) fn timeline_read(arguments: &Map<String, Value>) -> Result<Plan, ServiceError> {
    let mut forwarded = Map::new();
    if let Some(include_val) = arguments.get("include") {
        let items = include_val.as_array().ok_or_else(errors::invalid)?;
        if items.is_empty() || items.len() > 4 {
            return Err(errors::invalid());
        }
        let mut seen = BTreeSet::new();
        for item in items {
            let section = item.as_str().ok_or_else(errors::invalid)?;
            if !matches!(section, "settings" | "tracks" | "clips" | "storyboard")
                || !seen.insert(section)
            {
                return Err(errors::invalid());
            }
        }
        forwarded.insert("include".into(), include_val.clone());
    }
    let from_f = non_negative_frame(arguments, "from_f")?;
    let to_f = non_negative_frame(arguments, "to_f")?;
    if let (Some(from), Some(to)) = (from_f, to_f) {
        if to < from {
            return Err(errors::invalid());
        }
    }
    if let Some(from) = from_f {
        forwarded.insert("from_f".into(), json!(from));
    }
    if let Some(to) = to_f {
        forwarded.insert("to_f".into(), json!(to));
    }
    if let Some(limit_val) = arguments.get("limit") {
        let limit = limit_val.as_u64().ok_or_else(errors::invalid)?;
        if !(1..=MAX_TIMELINE_READ_LIMIT).contains(&limit) {
            return Err(errors::invalid());
        }
        forwarded.insert("limit".into(), json!(limit));
    }
    let clip = bounded_str(arguments, "clip", 64)?;
    let source = match arguments.get("source") {
        None => false,
        Some(Value::Bool(b)) => *b,
        Some(_) => return Err(errors::invalid()),
    };
    if clip.is_some() != source {
        return Err(errors::invalid());
    }
    if let Some(c) = clip {
        forwarded.insert("clip".into(), json!(c));
        forwarded.insert("source".into(), json!(true));
    }
    Ok(plan(
        Call::Tool {
            tool: "video_timeline_read",
            args: Value::Object(forwarded),
        },
        None,
        false,
        Output::Value,
    ))
}

pub(super) fn timeline_edit(arguments: &Map<String, Value>) -> Result<Plan, ServiceError> {
    let ops = arguments
        .get("ops")
        .and_then(Value::as_array)
        .ok_or_else(errors::invalid)?;
    validate_timeline_ops(ops)?;
    Ok(plan(
        Call::Tool {
            tool: "video_timeline_edit",
            args: json!({"ops": ops}),
        },
        None,
        true,
        Output::Value,
    ))
}

/// Shared wording with the Studio host so a direct caller and an MCP caller get the same instruction.
const MOTION_VERSION_REQUIRED: &str = "Changing an existing motion clip needs expected_version. Call video_timeline_read with clip and source set to true, then retry with the returned version.";

pub(super) fn motion_write(arguments: &Map<String, Value>) -> Result<Plan, ServiceError> {
    let html = bounded_str(arguments, "html", MAX_MOTION_WIRE_HTML_BYTES)?;
    let from_block = bounded_str(arguments, "from_block", 64)?;
    if html.is_some() == from_block.is_some() {
        return Err(errors::invalid());
    }

    let clip = bounded_str(arguments, "clip", 64)?;
    let place = arguments.get("place");
    if clip.is_some() == place.is_some() {
        return Err(errors::invalid());
    }

    let mut forwarded = Map::new();
    if let Some(h) = html {
        forwarded.insert("html".into(), json!(h));
    }
    if let Some(b) = from_block {
        forwarded.insert("from_block".into(), json!(b));
    }
    if let Some(c) = clip {
        forwarded.insert("clip".into(), json!(c));
    }
    if let Some(place_val) = place {
        let obj = place_val.as_object().ok_or_else(errors::invalid)?;
        if contains_forbidden_key(place_val)
            || obj
                .keys()
                .any(|k| !matches!(k.as_str(), "id" | "track" | "start" | "dur"))
        {
            return Err(errors::invalid());
        }
        if let Some(id_val) = obj.get("id") {
            let s = id_val.as_str().ok_or_else(errors::invalid)?;
            if s.is_empty() || s.len() > 64 {
                return Err(errors::invalid());
            }
        }
        if let Some(track_val) = obj.get("track") {
            let s = track_val.as_str().ok_or_else(errors::invalid)?;
            if s.is_empty() || s.len() > 64 {
                return Err(errors::invalid());
            }
        }
        let valid_start = match obj.get("start") {
            Some(Value::String(s)) => s == "end",
            Some(v) => v.as_u64().is_some(),
            None => false,
        };
        let dur = obj
            .get("dur")
            .and_then(Value::as_u64)
            .ok_or_else(errors::invalid)?;
        if !valid_start || dur == 0 {
            return Err(errors::invalid());
        }
        forwarded.insert("place".into(), place_val.clone());
    }
    if let Some(params_val) = arguments.get("params") {
        let params_obj = params_val.as_object().ok_or_else(errors::invalid)?;
        if params_obj.len() > MAX_MOTION_PARAM_DEFS
            || params_obj.iter().any(|(k, v)| {
                k.is_empty() || k.len() > 64 || !(v.is_string() || v.is_number() || v.is_boolean())
            })
        {
            return Err(errors::invalid());
        }
        forwarded.insert("params".into(), params_val.clone());
    }
    if let Some(defs_val) = arguments.get("params_def") {
        let defs = defs_val.as_array().ok_or_else(errors::invalid)?;
        if defs.len() > MAX_MOTION_PARAM_DEFS
            || defs
                .iter()
                .any(|d| !d.is_object() || contains_forbidden_key(d))
        {
            return Err(errors::invalid());
        }
        forwarded.insert("params_def".into(), defs_val.clone());
    }
    let expected_version = bounded_str(arguments, "expected_version", 80)?;
    let allow_discard = match arguments.get("allow_discard") {
        None => None,
        Some(Value::Bool(b)) => Some(*b),
        Some(_) => return Err(errors::invalid()),
    };
    if (expected_version.is_some() || allow_discard.is_some()) && clip.is_none() {
        return Err(errors::invalid());
    }
    if clip.is_some() && expected_version.is_none() {
        return Err(ServiceError::new(
            "invalid_arguments",
            MOTION_VERSION_REQUIRED,
            false,
        ));
    }
    if let Some(version) = expected_version {
        forwarded.insert("expected_version".into(), json!(version));
    }
    if let Some(allow) = allow_discard {
        forwarded.insert("allow_discard".into(), json!(allow));
    }
    if let Some(name) = bounded_str(arguments, "name", 256)? {
        forwarded.insert("name".into(), json!(name));
    }
    if let Some(scope) = bounded_str(arguments, "scope", 16)? {
        if !matches!(scope, "full" | "overlay") {
            return Err(errors::invalid());
        }
        forwarded.insert("scope".into(), json!(scope));
    }
    if let Some(shared_scope) = bounded_str(arguments, "shared_scope", 16)? {
        if !matches!(shared_scope, "single" | "all") {
            return Err(errors::invalid());
        }
        forwarded.insert("shared_scope".into(), json!(shared_scope));
    }

    Ok(plan(
        Call::Tool {
            tool: "video_motion_write",
            args: Value::Object(forwarded),
        },
        None,
        true,
        Output::Value,
    ))
}

pub(super) fn motion_blocks(arguments: &Map<String, Value>) -> Result<Plan, ServiceError> {
    let mut forwarded = Map::new();
    if let Some(family) = bounded_str(arguments, "family", 32)? {
        if !matches!(
            family,
            "title"
                | "lower-third"
                | "data"
                | "brand"
                | "ui"
                | "transition"
                | "background"
                | "overlay"
        ) {
            return Err(errors::invalid());
        }
        forwarded.insert("family".into(), json!(family));
    }
    if let Some(query) = bounded_str(arguments, "query", 256)? {
        forwarded.insert("query".into(), json!(query));
    }
    if let Some(limit_val) = arguments.get("limit") {
        let limit = limit_val.as_u64().ok_or_else(errors::invalid)?;
        if !(1..=50).contains(&limit) {
            return Err(errors::invalid());
        }
        forwarded.insert("limit".into(), json!(limit));
    }
    Ok(plan(
        Call::Tool {
            tool: "video_motion_blocks",
            args: Value::Object(forwarded),
        },
        None,
        false,
        Output::Value,
    ))
}
