//! Tool descriptors for SL16 timeline look and MP4 render MCP tools (`08-mcp-tools.md`).
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor};
use serde_json::json;

use super::super::schema_fields::{array, choices, id, integer, name, number, object, string};

pub(super) fn descriptors() -> Vec<ToolDescriptor> {
    vec![
        ToolDescriptor {
            name: "video_timeline_look".to_owned(),
            description: "Render sample frames across the compiled timeline and return a labeled contact sheet JPEG.".to_owned(),
            input_schema: object(
                json!({"canvas": id(), "times": array(number(Some(0.0), Some(1800.0)), 1, Some(6)), "width": integer(1, 960)}),
                &["canvas", "times"],
            ),
            effect: Effect::Read,
            title: None,
            scope: None,
            timeout_ms: Some(60_000),
            max_in_flight: Some(1),
            class: ToolClass::Parked,
        },
        ToolDescriptor {
            name: "video_render_start".to_owned(),
            description: "Start a local MP4 export of the canvas timeline and return the job id and time estimate.".to_owned(),
            input_schema: object(
                json!({
                    "canvas": id(),
                    "size": choices(&["project", "1080p", "4k"]),
                    "fps": {"type": "integer", "enum": [24, 25, 30, 60]},
                    "quality": choices(&["standard", "draft"]),
                    "name": name(),
                    "run_id": id()
                }),
                &["canvas"],
            ),
            effect: Effect::External,
            title: None,
            scope: None,
            timeout_ms: Some(15_000),
            max_in_flight: Some(1),
            class: ToolClass::Call,
        },
        ToolDescriptor {
            name: "video_render_status".to_owned(),
            description: "Read or wait up to 25 seconds on a timeline video export job.".to_owned(),
            input_schema: object(
                json!({"canvas": id(), "job": string(128, true), "wait_s": number(Some(0.0), Some(25.0))}),
                &["canvas", "job"],
            ),
            effect: Effect::Read,
            title: None,
            scope: None,
            timeout_ms: Some(30_000),
            max_in_flight: Some(8),
            class: ToolClass::Parked,
        },
        ToolDescriptor {
            name: "video_render_cancel".to_owned(),
            description: "Cancel an active timeline video export job.".to_owned(),
            input_schema: object(
                json!({"canvas": id(), "job": string(128, true), "run_id": id()}),
                &["canvas", "job"],
            ),
            effect: Effect::Write,
            title: None,
            scope: None,
            timeout_ms: Some(15_000),
            max_in_flight: Some(8),
            class: ToolClass::Call,
        },
        ToolDescriptor {
            name: "video_project_package".to_owned(),
            description: "Save a verified video as an offline, editable project folder in Downloads. Returns its folder name and snapshot hash.".to_owned(),
            input_schema: object(json!({"canvas": id(), "run_id": id()}), &["canvas"]),
            effect: Effect::External,
            title: None,
            scope: None,
            timeout_ms: Some(60_000),
            max_in_flight: Some(1),
            class: ToolClass::Parked,
        },
    ]
}
