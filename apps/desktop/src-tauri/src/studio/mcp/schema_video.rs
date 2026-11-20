//! Tool descriptors for video, media, timeline, audio generation, and motion MCP tools, kept under 24 KB total JSON.
#[path = "schema_motion.rs"]
mod schema_motion;

use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor};
use serde_json::{json, Value};

use super::schema_fields::{array, choices, id, integer, name, number, object, string};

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
        video_entry(
            "canvas_timeline_read",
            "Read the canvas timeline settings, tracks, clips, duration in frames, and pending clips.",
            object(
                json!({
                    "canvas": id(),
                    "include": include_sections(),
                    "from_f": {"type": "integer", "minimum": 0},
                    "to_f": {"type": "integer", "minimum": 0},
                    "limit": integer(1, 400)
                }),
                &["canvas"],
            ),
            Effect::Read,
            15_000,
        ),
        video_entry(
            "canvas_timeline_edit",
            "Apply an atomic batch of 1 to 64 timeline operations as one undoable step.",
            object(
                json!({
                    "canvas": id(),
                    "ops": array(timeline_op(), 1, Some(64)),
                    "run_id": id()
                }),
                &["canvas", "ops"],
            ),
            Effect::Write,
            15_000,
        ),
        video_entry(
            "canvas_generate_audio",
            "Begin music, voice, or experimental sound effect generation and return its placeholder immediately.",
            audio_schema(),
            Effect::External,
            15_000,
        ),
        transcribe_entry(),
        video_entry(
            "canvas_motion_write",
            "Sanitize, lint, store, and place or update a code-driven motion graphic clip as one undoable step.",
            schema_motion::motion_write_schema(),
            Effect::Write,
            15_000,
        ),
        video_entry(
            "canvas_motion_blocks",
            "List or search built-in motion graphic blocks by family and query (metadata only, up to 50 rows).",
            object(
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
                        "overlay"
                    ]),
                    "query": string(256, true),
                    "limit": integer(1, 50)
                }),
                &["canvas"],
            ),
            Effect::Read,
            15_000,
        ),
    ]
}

fn transcribe_entry() -> ToolDescriptor {
    let mut schema = object(
        json!({
            "canvas": id(),
            "node": id(),
            "clip": id(),
            "model": name(),
            "language": string(32, true),
            "to_captions": {"type": "boolean"},
            "run_id": id()
        }),
        &["canvas"],
    );
    schema["oneOf"] = json!([{"required": ["node"]}, {"required": ["clip"]}]);
    ToolDescriptor {
        name: "canvas_media_transcribe".to_owned(),
        description: "Transcribe spoken audio from a canvas media layer or timeline clip and optionally populate captions.".to_owned(),
        input_schema: schema,
        effect: Effect::External,
        title: None,
        scope: None,
        timeout_ms: Some(15_000),
        max_in_flight: Some(8),
        class: ToolClass::Parked,
    }
}

fn include_sections() -> Value {
    let mut schema = array(choices(&["settings", "tracks", "clips"]), 1, Some(3));
    schema["uniqueItems"] = json!(true);
    schema
}

fn timeline_op() -> Value {
    object(
        json!({
            "op": choices(&[
                "track_add",
                "track_set",
                "track_move",
                "track_remove",
                "settings",
                "place",
                "move",
                "trim",
                "split",
                "remove",
                "duplicate",
                "set",
                "replace_source"
            ]),
            "id": string(64, true),
            "kind": choices(&["video", "overlay", "motion", "music", "voice", "sfx", "caption"]),
            "name": name(),
            "at": {"type": "integer", "minimum": 0},
            "to": {"type": "integer", "minimum": 0},
            "muted": {"type": "boolean"},
            "locked": {"type": "boolean"},
            "gainDb": number(Some(-60.0), Some(12.0)),
            "duck": {"type": "boolean"},
            "duckDb": number(Some(-60.0), Some(0.0)),
            "width": integer(240, 3840),
            "height": integer(240, 3840),
            "fps": {"type": "integer", "enum": [24, 25, 30, 60]},
            "track": string(64, true),
            "start": {
                "anyOf": [
                    {"type": "integer", "minimum": 0},
                    {"type": "string", "enum": ["end"]}
                ]
            },
            "dur": {"type": "integer", "minimum": 1},
            "from_nodes": array(id(), 1, Some(64)),
            "layout": choices(&["sequence"]),
            "gap": {"type": "integer", "minimum": 0},
            "transition": object(
                json!({
                    "kind": choices(&["dissolve", "fade-black", "wipe-left", "wipe-right", "slide-left", "slide-right"]),
                    "frames": integer(1, 900)
                }),
                &["kind", "frames"],
            ),
            "fit_to_music": string(64, true),
            "stillMotion": choices(&["none", "zoom-in", "zoom-out", "pan-left", "pan-right"]),
            "edge": choices(&["start", "end"]),
            "ripple": {"type": "boolean"},
            "keepTrim": {"type": "boolean"},
            "clip": {"type": "object"},
            "patch": {"type": "object"},
            "src": {"type": "object"}
        }),
        &["op"],
    )
}

fn audio_schema() -> Value {
    let params = object(
        json!({
            "length_s": integer(1, 600),
            "instrumental": {"type": "boolean"},
            "voice": name(),
            "speed": number(Some(0.25), Some(4.0)),
            "instructions": string(500, true),
            "seed": {"type": "integer"}
        }),
        &[],
    );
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
    let at = object(
        json!({"x": number(None, None), "y": number(None, None)}),
        &["x", "y"],
    );
    object(
        json!({
            "canvas": id(),
            "run_id": id(),
            "kind": choices(&["music", "voice", "sfx"]),
            "prompt": string(2000, true),
            "text": string(5000, true),
            "model": name(),
            "params": params,
            "refs": array(id(), 0, Some(3)),
            "reference": id(),
            "near": id(),
            "group": id(),
            "at": at,
            "place": place
        }),
        &["canvas", "kind"],
    )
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
