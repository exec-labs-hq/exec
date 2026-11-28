//! Tool descriptors for video, media, timeline, audio generation, and motion MCP tools, kept under 24 KB total JSON.
#[path = "schema_motion.rs"]
mod schema_motion;

use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor};
use serde_json::{json, Value};

use super::schema_fields::{array, choices, id, integer, name, number, object, string};

#[path = "schema_render.rs"]
mod render;
#[path = "schema_video_generation.rs"]
mod video_generation;

pub(super) fn video_open_schema() -> Value {
    let mut schema = object(
        json!({"canvas":id(),
            "create":object(json!({"title":name(),"worktree":string(4096,true),"draft":{"type":"boolean"},"import_motion":string(1024,true)}), &["title"])}),
        &[],
    );
    schema["oneOf"] = json!([{"required":["canvas"]},{"required":["create"]}]);
    schema
}

pub(super) fn descriptors() -> Vec<ToolDescriptor> {
    let mut entries = vec![
        video_entry(
            "video_media_probe",
            "Inspect a project video or audio item (by media hash, timeline clip id, or layer id) and return its kind, duration, size, fps, codec, bytes, and proxy readiness.",
            probe_schema(),
            Effect::Read,
            15_000,
        ),
        video_entry(
            "video_media_frame",
            "Extract a PNG frame from a project video item (by media hash, timeline clip id, or layer id) at first, last, or a millisecond timestamp and register it in the project.",
            frame_schema(),
            Effect::Write,
            20_000,
        ),
        video_entry(
            "video_media_import",
            "Import a worktree-relative .glb 3D model, audio (.wav, .mp3, .m4a, .aac, .aiff), image (.png, .jpg, .webp), or video (.mp4, .mov) file into the video project.",
            object(json!({"canvas": id(), "file": string(1024, true), "run_id": id()}), &["canvas", "file"]),
            Effect::Write,
            30_000,
        ),
        video_entry(
            "video_timeline_verify",
            "Check the timeline for gaps, missing media, silent cuts and other problems, and return findings with codes.",
            object(json!({"canvas": id()}), &["canvas"]),
            Effect::Read,
            15_000,
        ),
        video_entry(
            "video_timeline_read",
            "Read the canvas timeline settings, tracks, clips, duration in frames, and pending clips. With clip and source true, read one motion clip's source, parameters, layers and the version to pass to video_motion_write.",
            object(
                json!({
                    "canvas": id(),
                    "include": include_sections(),
                    "from_f": {"type": "integer", "minimum": 0},
                    "to_f": {"type": "integer", "minimum": 0},
                    "limit": integer(1, 400),
                    "clip": string(64, true),
                    "source": {"type": "boolean"}
                }),
                &["canvas"],
            ),
            Effect::Read,
            15_000,
        ),
        video_entry(
            "video_timeline_edit",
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
            "video_generate_audio",
            "Generate music, voice, or experimental sound effects on the timeline and return a pending clip immediately.",
            video_generation::audio_schema(),
            Effect::External,
            15_000,
        ),
        video_entry(
            "video_generate",
            "Generate an image, music, sound effect, or voice as a project asset. Set a unique request_id for each take. Reuse it with the same input to recover a lost reply. Use video_generation_status to get the asset, then place it at the correct cue.",
            video_generation::generation_schema(),
            Effect::External,
            15_000,
        ),
        transcribe_entry(),
        video_entry(
            "video_motion_write",
            "Sanitize, lint, store, and place or update a code-driven motion graphic clip as one undoable step. Updating an existing clip requires expected_version from video_timeline_read with clip and source true.",
            schema_motion::motion_write_schema(),
            Effect::Write,
            15_000,
        ),
        schema_motion::motion_blocks_entry(),
        schema_motion::motion_check_entry(),
    ];
    entries.extend(render::descriptors());
    entries
}

fn media_selector_one_of() -> Value {
    json!([
        {"required": ["node"]},
        {"required": ["hash"]},
        {"required": ["media"]},
        {"required": ["clip"]}
    ])
}

fn probe_schema() -> Value {
    let mut schema = object(
        json!({
            "canvas": id(),
            "node": id(),
            "hash": id(),
            "media": id(),
            "clip": id()
        }),
        &["canvas"],
    );
    schema["allOf"] = json!([{"oneOf": media_selector_one_of()}]);
    schema
}

fn frame_schema() -> Value {
    let mut schema = object(
        json!({
            "canvas": id(),
            "node": id(),
            "hash": id(),
            "media": id(),
            "clip": id(),
            "at": {
                "anyOf": [
                    {"type": "string", "enum": ["first", "last"]},
                    {"type": "integer", "minimum": 0}
                ]
            },
            "near": id(),
            "run_id": id()
        }),
        &["canvas", "at"],
    );
    schema["allOf"] = json!([{"oneOf": media_selector_one_of()}]);
    schema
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
        name: "video_media_transcribe".to_owned(),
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
    let mut schema = array(
        choices(&["settings", "tracks", "clips", "storyboard"]),
        1,
        Some(4),
    );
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
                "replace_source",
                "storyboard"
            ]),
            "id": string(64, true),
            "right_id": string(64, true),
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
            "require_empty": {"type": "boolean", "description": "For a settings op, require the timeline to be empty before applying the batch."},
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
            "src": {"type": "object"},
            "edit": {"type": "object", "description": "For a storyboard op: {kind: add|update|remove|reorder|comment|resolve|approve|unapprove, ...}."}
        }),
        &["op"],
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
