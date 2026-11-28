//! Audio generation MCP helpers (`video_generate_audio`, per-kind `canvas_models`, extended status).
use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use crate::studio::{
    generation::{PersonChips, SavedForModels},
    host::errors,
};

const AUDIO_REQUEST_KEYS: [&str; 7] =
    ["kind", "prompt", "text", "model", "params", "refs", "place"];

pub(super) fn models_kind_from(
    args: &Map<String, Value>,
    is_video: bool,
) -> Result<&'static str, ServiceError> {
    match args.get("kind") {
        None => Ok(if is_video { "music" } else { "image" }),
        Some(Value::String(k)) => match k.as_str() {
            "image" => Ok("image"),
            "music" => Ok("music"),
            "voice" => Ok("voice"),
            "sfx" => Ok("sfx"),
            "transcribe" => Ok("transcribe"),
            _ => Err(errors::invalid()),
        },
        Some(_) => Err(errors::invalid()),
    }
}

pub(super) fn audio_request_from(args: &Map<String, Value>) -> Result<Value, ServiceError> {
    audio_request(args, true)
}

pub(super) fn audio_request(
    args: &Map<String, Value>,
    place_on_timeline: bool,
) -> Result<Value, ServiceError> {
    let Some(kind) = args.get("kind").and_then(Value::as_str) else {
        return Err(errors::invalid());
    };
    match kind {
        "music" | "sfx" => {
            if args
                .get("prompt")
                .and_then(Value::as_str)
                .is_none_or(|p| p.trim().is_empty())
                || args.contains_key("text")
                || args.contains_key("reference")
            {
                return Err(errors::invalid());
            }
        }
        "voice" => {
            if args
                .get("text")
                .and_then(Value::as_str)
                .is_none_or(|t| t.trim().is_empty())
                || args.contains_key("prompt")
            {
                return Err(errors::invalid());
            }
        }
        _ => return Err(errors::invalid()),
    }
    let mut out: Map<String, Value> = AUDIO_REQUEST_KEYS
        .iter()
        .filter_map(|key| {
            args.get(*key)
                .map(|value| ((*key).to_owned(), value.clone()))
        })
        .collect();
    if place_on_timeline {
        out.entry("place").or_insert_with(|| json!({ "start": 0 }));
    }
    if let Some(reference) = args.get("reference") {
        let Some(ref_id) = reference
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 128)
        else {
            return Err(errors::invalid());
        };
        if !out.contains_key("refs") {
            out.insert("refs".into(), json!([ref_id]));
        }
    }
    Ok(Value::Object(out))
}

pub(super) fn current_for_canvas(
    catalog: &Value,
    saved: Option<&SavedForModels>,
    chips: Option<&PersonChips>,
) -> Value {
    let Some(saved) = saved else {
        return Value::Null;
    };
    let empty_chips = PersonChips::default();
    let chips = chips.unwrap_or(&empty_chips);
    let models = catalog.get("models").and_then(Value::as_array);
    let offered = |r: &str| {
        models.is_some_and(|arr| {
            arr.iter()
                .any(|m| m.get("ref").and_then(Value::as_str) == Some(r))
        })
    };
    let chosen_model = chips
        .model
        .as_deref()
        .filter(|r| offered(r))
        .or_else(|| saved.model.as_deref().filter(|r| offered(r)))
        .or_else(|| {
            catalog
                .get("default")
                .and_then(Value::as_str)
                .filter(|r| offered(r))
        });
    let mut effective_params = saved.params.clone();
    for key in &chips.set_by_person {
        if let Some(val) = chips.params.get(key) {
            effective_params.insert(key.clone(), val.clone());
        }
    }
    json!({
        "model": chosen_model,
        "params": effective_params,
        "set_by_person": chips.set_by_person,
    })
}

/// Host status as public status, preserving partial-result evidence and snake-case fields.
pub(in crate::studio::mcp) fn public_status(status: Value) -> Value {
    let mut out = Map::new();
    for key in [
        "kind", "state", "done", "total", "error", "partial", "items", "words", "language", "clip",
        "assets",
    ] {
        if let Some(value) = status.get(key) {
            out.insert(key.to_owned(), value.clone());
        }
    }
    if let Some(elapsed) = status.get("elapsedS") {
        out.insert("elapsed_s".into(), elapsed.clone());
    }
    if let Some(ids) = status.get("nodeIds") {
        out.insert("node_ids".into(), ids.clone());
    }
    if let Some(caption) = status.get("captionClipId") {
        out.insert("caption_clip".into(), caption.clone());
    }
    Value::Object(out)
}
