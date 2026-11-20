//! JSON schema for `canvas_motion_write` (SL12), extracted to keep `schema_video.rs` under 300 lines.
use serde_json::{json, Value};

use super::super::schema_fields::{array, choices, id, name, object, string};

pub(super) fn motion_write_schema() -> Value {
    let param_scalar = json!({
        "anyOf": [
            {"type": "string"},
            {"type": "number"},
            {"type": "boolean"}
        ]
    });
    let param_def = object(
        json!({
            "key": string(64, true),
            "type": choices(&["text", "color", "number", "enum", "image", "font", "bool"]),
            "label": string(128, true),
            "default": param_scalar,
            "min": {"type": "number"},
            "max": {"type": "number"},
            "options": array(string(128, true), 1, Some(64))
        }),
        &["key", "type", "label", "default"],
    );
    let place = object(
        json!({
            "id": string(64, true),
            "track": string(64, true),
            "start": {
                "anyOf": [
                    {"type": "integer", "minimum": 0},
                    {"type": "string", "enum": ["end"]}
                ]
            },
            "dur": {"type": "integer", "minimum": 1}
        }),
        &["start", "dur"],
    );
    let mut schema = object(
        json!({
            "canvas": id(),
            "html": string(262_144, true),
            "from_block": string(64, true),
            "params": {
                "type": "object",
                "additionalProperties": param_scalar
            },
            "params_def": array(param_def, 0, Some(64)),
            "clip": string(64, true),
            "place": place,
            "name": name(),
            "scope": choices(&["full", "overlay"]),
            "run_id": id()
        }),
        &["canvas"],
    );
    schema["allOf"] = json!([
        {"oneOf": [{"required": ["html"]}, {"required": ["from_block"]}]},
        {"oneOf": [{"required": ["clip"]}, {"required": ["place"]}]}
    ]);
    schema
}
