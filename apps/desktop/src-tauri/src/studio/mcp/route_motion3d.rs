//! Validation and telemetry for `scene3d`, `assets`, and placement in `video_motion_write`.
use exec_domain::lifecycle_switch;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use crate::studio::{host::errors, manifest};

pub(super) const MAX_SCENE3D_WIRE_BYTES: usize = 262_144;
pub(super) const MAX_SCENE3D_ASSETS: usize = 32;

pub(super) fn contains_forbidden_key(value: &Value) -> bool {
    match value {
        Value::Object(map) => map.iter().any(|(k, child)| {
            matches!(k.as_str(), "path" | "url") || contains_forbidden_key(child)
        }),
        Value::Array(items) => items.iter().any(contains_forbidden_key),
        _ => false,
    }
}

fn valid_asset_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && !matches!(
            key,
            "path" | "url" | "__proto__" | "constructor" | "prototype"
        )
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(super) fn validate_place_object(place_val: &Value) -> Result<(), ServiceError> {
    let obj = place_val.as_object().ok_or_else(errors::invalid)?;
    if contains_forbidden_key(place_val)
        || obj
            .keys()
            .any(|k| !matches!(k.as_str(), "id" | "track" | "start" | "dur"))
    {
        return Err(errors::invalid());
    }
    for key in ["id", "track"] {
        if let Some(val) = obj.get(key) {
            let s = val.as_str().ok_or_else(errors::invalid)?;
            if s.is_empty() || s.len() > 64 {
                return Err(errors::invalid());
            }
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
    Ok(())
}

pub(super) fn validate_and_forward_scene3d(
    arguments: &Map<String, Value>,
    forwarded: &mut Map<String, Value>,
) -> Result<bool, ServiceError> {
    let has_scene3d = arguments.contains_key("scene3d");
    let has_preset = arguments.contains_key("from_preset");
    let has_patch = arguments.contains_key("patch_3d");
    if !has_scene3d && !has_preset && !has_patch {
        if arguments.contains_key("assets") {
            return Err(errors::invalid());
        }
        return Ok(false);
    }
    if !lifecycle_switch::enabled(lifecycle_switch::MOTION_3D) {
        exec_runtime_metrics::inc(
            exec_runtime_metrics::VIDEO_MOTION3D_EVENTS_TOTAL,
            &[("event", "refused")],
        );
        return Err(ServiceError::new(
            "refused",
            "3D scenes are currently disabled.",
            false,
        ));
    }
    if let Some(preset_val) = arguments.get("from_preset") {
        let p = preset_val.as_str().ok_or_else(errors::invalid)?;
        if !matches!(p, "product-orbit" | "cards-in-depth" | "audio-pulse") {
            return Err(errors::invalid());
        }
        forwarded.insert("from_preset".into(), json!(p));
    }
    if let Some(patch_val) = arguments.get("patch_3d") {
        let arr = patch_val.as_array().ok_or_else(errors::invalid)?;
        if arr.is_empty()
            || arr.len() > 64
            || arr
                .iter()
                .any(|op| !op.is_object() || contains_forbidden_key(op))
        {
            return Err(errors::invalid());
        }
        if serde_json::to_vec(patch_val)
            .map_err(|_| errors::invalid())?
            .len()
            > MAX_SCENE3D_WIRE_BYTES
        {
            return Err(errors::invalid());
        }
        forwarded.insert("patch_3d".into(), patch_val.clone());
    }
    let Some(scene3d_val) = arguments.get("scene3d") else {
        if let Some(assets_val) = arguments.get("assets") {
            validate_assets_map(assets_val, forwarded)?;
        }
        return Ok(true);
    };
    if !scene3d_val.is_object() || contains_forbidden_key(scene3d_val) {
        return Err(errors::invalid());
    }
    if serde_json::to_vec(scene3d_val)
        .map_err(|_| errors::invalid())?
        .len()
        > MAX_SCENE3D_WIRE_BYTES
    {
        return Err(errors::invalid());
    }
    if let Some(assets_val) = arguments.get("assets") {
        validate_assets_map(assets_val, forwarded)?;
    }
    forwarded.insert("scene3d".into(), scene3d_val.clone());
    Ok(true)
}

fn validate_assets_map(
    assets_val: &Value,
    forwarded: &mut Map<String, Value>,
) -> Result<(), ServiceError> {
    let assets_obj = assets_val.as_object().ok_or_else(errors::invalid)?;
    if assets_obj.len() > MAX_SCENE3D_ASSETS {
        return Err(errors::invalid());
    }
    for (key, val) in assets_obj {
        let Some(hash) = val.as_str() else {
            return Err(errors::invalid());
        };
        if !valid_asset_key(key) || !manifest::sha1_hex(hash) {
            return Err(errors::invalid());
        }
    }
    forwarded.insert("assets".into(), assets_val.clone());
    Ok(())
}

pub(super) fn record_scene_written() {
    exec_runtime_metrics::inc(
        exec_runtime_metrics::VIDEO_MOTION3D_EVENTS_TOTAL,
        &[("event", "scene_written")],
    );
}

#[cfg(test)]
#[path = "motion3d_route_tests.rs"]
mod tests;
