//! Tool descriptors for video/media MCP tools (`Kind::Video`), kept under 24 KB total JSON.
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor};
use serde_json::{json, Value};

use super::schema_fields::{id, object};

pub(super) fn descriptors() -> Vec<ToolDescriptor> {
    vec![
        video_entry(
            "canvas_media_probe",
            "Inspect a canvas video or audio layer and return its kind, duration, size, fps, codec, bytes, and proxy readiness.",
            object(json!({"canvas": id(), "node": id()}), &["canvas", "node"]),
            Effect::Read,
            15_000,
        ),
        video_entry(
            "canvas_media_frame",
            "Extract a PNG frame from a canvas video layer at first, last, or a millisecond timestamp and place it as an image layer.",
            object(
                json!({
                    "canvas": id(),
                    "node": id(),
                    "at": {
                        "anyOf": [
                            {"type": "string", "enum": ["first", "last"]},
                            {"type": "integer", "minimum": 0}
                        ]
                    },
                    "near": id(),
                    "run_id": id()
                }),
                &["canvas", "node", "at"],
            ),
            Effect::Write,
            20_000,
        ),
    ]
}

fn video_entry(
    name: &str,
    description: &str,
    input_schema: Value,
    effect: Effect,
    timeout_ms: u64,
) -> ToolDescriptor {
    ToolDescriptor {
        name: name.to_owned(),
        description: description.to_owned(),
        input_schema,
        effect,
        title: None,
        scope: None,
        timeout_ms: Some(timeout_ms),
        max_in_flight: Some(8),
        class: ToolClass::Call,
    }
}
