#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Fail-before-fix MCP tests for SL10 (`video_generate_audio`, per-kind `canvas_models`, extended status, `music-voice.md`).
use std::path::Path;

use exec_mcp_protocol::{
    canvas::CANVAS_TOOLS,
    tool::{Effect, ToolClass},
};
use serde_json::{json, Map, Value};

use super::generation_audio_call::{audio_request_from, current_for_canvas, models_kind_from};
use super::public_status;
use crate::studio::{
    generation::{PersonChips, SavedForModels},
    mcp::{activity::activity_label, provider::strict_top_level, route, schemas::descriptors},
};

fn obj(v: Value) -> Map<String, Value> {
    v.as_object().unwrap().clone()
}

#[test]
fn video_generate_audio_is_registered_with_15s_timeout_external_effect_and_activity_label() {
    assert_eq!(CANVAS_TOOLS.len(), 44);
    assert!(CANVAS_TOOLS.contains(&"video_generate_audio"));
    let all = descriptors();
    let audio = all
        .iter()
        .find(|t| t.name == "video_generate_audio")
        .expect("video_generate_audio descriptor missing");
    assert_eq!(audio.timeout_ms, Some(15_000));
    assert_eq!(audio.effect, Effect::External);
    assert!(matches!(
        route::kind("video_generate_audio"),
        Some(route::Kind::Generation)
    ));
    assert_eq!(
        activity_label("video_generate_audio"),
        Some("Generating audio")
    );

    let status_tool = all
        .iter()
        .find(|t| t.name == "canvas_generation_status")
        .unwrap();
    assert_eq!(status_tool.class, ToolClass::Parked);
}

#[test]
fn canvas_models_accepts_all_five_kinds_and_publishes_current_with_person_chips() {
    let models_tool = descriptors()
        .into_iter()
        .find(|t| t.name == "canvas_models")
        .unwrap();
    let enum_vals = models_tool.input_schema["properties"]["kind"]["enum"]
        .as_array()
        .unwrap();
    assert_eq!(
        enum_vals,
        &[
            json!("image"),
            json!("music"),
            json!("voice"),
            json!("sfx"),
            json!("transcribe")
        ]
    );

    let catalog = json!({
        "default": "openrouter:google/lyria-3-pro-preview",
        "models": [{
            "ref": "openrouter:google/lyria-3-pro-preview",
            "params": {
                "length_s": {"type": "range", "min": 5, "max": 180, "default": "60"},
                "instrumental": {"type": "boolean", "default": "true"}
            }
        }]
    });
    let mut saved_params = Map::new();
    saved_params.insert("length_s".into(), json!(45));
    let mut person_params = Map::new();
    person_params.insert("instrumental".into(), json!(false));
    let saved = SavedForModels {
        model: Some("openrouter:google/lyria-3-pro-preview".into()),
        params: saved_params,
    };
    let chips = PersonChips {
        model: None,
        params: person_params,
        set_by_person: vec!["instrumental".into()],
    };
    let current = current_for_canvas(&catalog, Some(&saved), Some(&chips));
    assert_eq!(
        current,
        json!({
            "model": "openrouter:google/lyria-3-pro-preview",
            "params": {"length_s": 45, "instrumental": false},
            "set_by_person": ["instrumental"]
        })
    );
}

#[test]
fn canvas_generation_status_publishes_kind_elapsed_s_and_items() {
    let out = public_status(json!({
        "kind": "music",
        "state": "running",
        "done": 0,
        "total": 1,
        "elapsedS": 12,
        "items": [{"node": "14:2", "state": "running"}],
        "secret": "hidden"
    }));
    assert_eq!(
        out,
        json!({
            "kind": "music",
            "state": "running",
            "done": 0,
            "total": 1,
            "elapsed_s": 12,
            "items": [{"node": "14:2", "state": "running"}]
        })
    );
}

#[test]
fn audio_request_from_strips_identity_and_validates_kind_specific_fields() {
    let music = audio_request_from(&obj(json!({
        "canvas": "cp_1",
        "run_id": "run_1",
        "kind": "music",
        "prompt": "Warm lo-fi groove",
        "params": {"length_s": 30, "instrumental": true}
    })))
    .unwrap();
    assert_eq!(
        music,
        json!({
            "kind": "music",
            "prompt": "Warm lo-fi groove",
            "params": {"length_s": 30, "instrumental": true},
            "place": {"start": 0}
        })
    );

    let voice = audio_request_from(&obj(json!({
        "canvas": "cp_1",
        "kind": "voice",
        "text": "Welcome to Exec.",
        "reference": "11:2",
        "place": {"track": "trk_v", "start": "end"}
    })))
    .unwrap();
    assert_eq!(
        voice,
        json!({
            "kind": "voice",
            "text": "Welcome to Exec.",
            "refs": ["11:2"],
            "place": {"track": "trk_v", "start": "end"}
        })
    );

    // Voice rejects prompt; music rejects text.
    assert!(audio_request_from(&obj(json!({
        "canvas": "cp_1", "kind": "voice", "text": "Hi", "prompt": "No"
    })))
    .is_err());
    assert!(audio_request_from(&obj(json!({
        "canvas": "cp_1", "kind": "music", "prompt": "Beat", "text": "No"
    })))
    .is_err());
}

#[test]
fn video_models_defaults_to_music_and_both_surfaces_accept_explicit_image() {
    assert_eq!(
        models_kind_from(&obj(json!({"canvas": "cp_1"})), true).unwrap(),
        "music"
    );
    assert_eq!(
        models_kind_from(&obj(json!({"canvas": "cp_1", "kind": "voice"})), true).unwrap(),
        "voice"
    );
    assert_eq!(
        models_kind_from(&obj(json!({"canvas": "cp_1", "kind": "image"})), true).unwrap(),
        "image"
    );
    assert_eq!(
        models_kind_from(&obj(json!({"canvas": "cp_1"})), false).unwrap(),
        "image"
    );
}

#[test]
fn music_voice_skill_file_is_under_120_lines_has_zero_em_dashes_and_teaches_valid_calls() {
    let registered = exec_domain::orchestration::skills::skill_files("exec-video-guide")
        .expect("exec-video-guide registered");
    assert!(
        registered.iter().any(|f| f.path == "music-voice.md"),
        "music-voice.md must be registered in VIDEO_GUIDE_FILES"
    );
    let skill_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("crates/exec-domain/src/orchestration/skills/video_guide/music-voice.md");
    let contents = std::fs::read_to_string(&skill_path).expect("music-voice.md must exist");
    let lines = contents.lines().count();
    assert!(
        lines < 120,
        "music-voice.md has {lines} lines (must be < 120)"
    );
    let lower = contents.to_lowercase();
    for banned in [
        "\u{2014}",
        "sidecar",
        "local service",
        "handshake",
        "transport",
        "rejected",
        "bridge",
    ] {
        assert!(
            !lower.contains(banned),
            "music-voice.md contains banned term {banned:?}"
        );
    }
    for required in [
        "video_generate_audio",
        "video_models",
        "video_generation_status",
        "lyria-3-pro-preview",
        "lyria-3-clip-preview",
        "2.5",
        "experimental",
    ] {
        assert!(
            contents.contains(required),
            "music-voice.md missing `{required}`"
        );
    }
    let catalog = descriptors();
    let mut rest = contents.as_str();
    let mut call_count = 0usize;
    while let Some(start) = rest.find("```call\n") {
        let after = &rest[start + "```call\n".len()..];
        let end = after.find("```").expect("closing fence for ```call");
        let block = after[..end].trim();
        let (tool, raw_json) = block
            .split_once(|c: char| c.is_ascii_whitespace())
            .expect("tool + json");
        let args: Value = serde_json::from_str(raw_json.trim()).expect("valid json in call block");
        let map = strict_top_level(tool, args).expect("strict top level");
        let desc = catalog
            .iter()
            .find(|d| d.name == tool)
            .expect("descriptor exists");
        if let Some(req) = desc.input_schema["required"].as_array() {
            for key in req.iter().filter_map(Value::as_str) {
                assert!(map.contains_key(key), "{tool} missing required `{key}`");
            }
        }
        if tool == "video_generate_audio" {
            audio_request_from(&map).expect("valid video_generate_audio call in skill");
        }
        call_count += 1;
        rest = &after[end + 3..];
    }
    assert!(call_count >= 5, "expected >= 5 runnable ```call blocks");
}

#[test]
fn timeline_audio_status_retains_its_clip_identity_without_canvas_nodes() {
    let status =
        json!({"kind":"music","state":"done","done":1,"total":1,"items":[],"clip":"track_clip"});
    assert_eq!(public_status(status)["clip"], "track_clip");
}
