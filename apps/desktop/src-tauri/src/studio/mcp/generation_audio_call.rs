//! Audio generation MCP helpers (`canvas_generate_audio`, per-kind `canvas_models`, extended status).
use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use crate::studio::{
    generation::{PersonChips, SavedForModels},
    host::errors,
};

const AUDIO_REQUEST_KEYS: [&str; 10] = [
    "kind", "prompt", "text", "model", "params", "refs", "near", "group", "at", "place",
];

pub(super) fn audio_request_from(args: &Map<String, Value>) -> Result<Value, ServiceError> {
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
