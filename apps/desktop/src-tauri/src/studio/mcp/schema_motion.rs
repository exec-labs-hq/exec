//! JSON schemas and descriptors for motion MCP tools (SL12..SL14), extracted to keep `schema_video.rs` under 300 lines.
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor};
use serde_json::{json, Value};

use super::super::schema_fields::{array, choices, id, integer, name, number, object, string};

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
            "from_preset": choices(&["product-orbit", "cards-in-depth", "audio-pulse"]),
            "scene3d": {"type": "object"},
            "patch_3d": array(json!({"type": "object"}), 1, Some(64)),
            "assets": {
                "type": "object",
                "additionalProperties": {"type": "string", "minLength": 40, "maxLength": 40}
            },
            "params": {
                "type": "object",
                "additionalProperties": param_scalar
            },
            "params_def": array(param_def, 0, Some(64)),
            "clip": string(64, true),
            "place": place,
            "name": name(),
            "scope": choices(&["full", "overlay"]),
            "shared_scope": choices(&["single", "all"]),
            "expected_version": string(80, true),
            "allow_discard": {"type": "boolean"},
            "run_id": id()
        }),
        &["canvas"],
    );
    schema["allOf"] = json!([
        {"oneOf": [{"required": ["html"]}, {"required": ["from_block"]}, {"required": ["from_preset"]}, {"required": ["scene3d"]}, {"required": ["patch_3d"]}]},
        {"oneOf": [{"required": ["clip"]}, {"required": ["place"]}]}
    ]);
    schema
}

pub(super) fn motion_blocks_entry() -> ToolDescriptor {
    ToolDescriptor {
        name: "video_motion_blocks".to_owned(),
        description: "List or search built-in motion graphic blocks by family and query (metadata only, up to 50 rows).".to_owned(),
        input_schema: object(
            json!({
                "canvas": id(),
                "family": choices(&[
                    "title",
                    "lower-third",
                    "data",
                    "brand",
                    "ui",
                    "transition",
                    "background",
                    "overlay",
                    "3d"
                ]),
                "query": string(256, true),
                "limit": integer(1, 50)
            }),
            &["canvas"],
        ),
        effect: Effect::Read,
        title: None,
        scope: None,
        timeout_ms: Some(15_000),
        max_in_flight: Some(8),
        class: ToolClass::Call,
    }
}

pub(super) fn motion_check_entry() -> ToolDescriptor {
    ToolDescriptor {
        name: "video_motion_check".to_owned(),
        description: "Audit a motion clip across rendered frames and return static, layout, and contact sheet JPEG findings.".to_owned(),
        input_schema: object(
            json!({
                "canvas": id(),
                "clip": string(64, true),
                "at": array(number(Some(0.0), Some(1.0)), 1, Some(6))
            }),
            &["canvas", "clip"],
        ),
        effect: Effect::Read,
        title: None,
        scope: None,
        timeout_ms: Some(60_000),
        max_in_flight: Some(1),
        class: ToolClass::Parked,
    }
}
