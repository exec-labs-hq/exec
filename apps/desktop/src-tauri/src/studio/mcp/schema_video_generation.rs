//! Authored video assets are independent of timeline and Canvas placement.
use serde_json::{json, Value};

use super::super::schema_fields::{array, choices, id, integer, name, number, object, string};

pub(super) fn generation_schema() -> Value {
    let mut params = audio_params();
    params["properties"]["resolution"] = name();
    params["properties"]["aspect_ratio"] = name();
    params["properties"]["quality"] = name();
    let mut request_id = string(128, true);
    request_id["pattern"] = json!("^[A-Za-z0-9_-]+$");
    let mut schema = object(
        json!({
            "canvas": id(),
            "run_id": id(),
            "request_id": request_id,
            "kind": choices(&["image", "music", "sfx", "voice"]),
            "prompt": string(4000, true),
            "text": string(5000, true),
            "reference": id(),
            "model": name(),
            "params": params
        }),
        &["canvas", "kind", "request_id"],
    );
    schema["oneOf"] = json!([
        {"properties":{"kind":{"const":"image"},"text":false,"reference":false},"required":["prompt"]},
        {"properties":{"kind":{"enum":["music","sfx"]},"prompt":{"maxLength":2000},"text":false,"reference":false},"required":["prompt"]},
        {"properties":{"kind":{"const":"voice"},"prompt":false},"required":["text"]}
    ]);
    schema
}

pub(super) fn audio_schema() -> Value {
    let place = object(
        json!({
            "track": id(),
            "start": {
                "anyOf": [
                    {"type": "integer", "minimum": 0},
                    {"type": "string", "enum": ["end"]}
                ]
            }
        }),
        &[],
    );
    object(
        json!({
            "canvas": id(),
            "run_id": id(),
            "kind": choices(&["music", "voice", "sfx"]),
            "prompt": string(2000, true),
            "text": string(5000, true),
            "model": name(),
            "params": audio_params(),
            "refs": array(id(), 0, Some(3)),
            "reference": id(),
            "place": place
        }),
        &["canvas", "kind"],
    )
}

fn audio_params() -> Value {
    object(
        json!({
            "length_s": integer(1, 600),
            "instrumental": {"type": "boolean"},
            "voice": name(),
            "speed": number(Some(0.25), Some(4.0)),
            "instructions": string(500, true),
            "seed": {"type": "integer"}
        }),
        &[],
    )
}
