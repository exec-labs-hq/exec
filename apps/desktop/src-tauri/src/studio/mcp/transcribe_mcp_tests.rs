#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Fail-before-fix MCP tests for `canvas_media_transcribe` (SL11).

use exec_mcp_protocol::{
    canvas::CANVAS_TOOLS,
    tool::{Effect, ToolClass},
};
use serde_json::{json, Map, Value};

use super::transcribe::parse_transcribe_args;
use crate::studio::mcp::{
    activity::{activity_label, descriptor_effect},
    generation_call::public_status,
    route::{kind, Kind},
    schemas::descriptors,
};

fn map(v: Value) -> Map<String, Value> {
    v.as_object().unwrap().clone()
}

#[test]
fn canvas_media_transcribe_is_registered_parked_external_video_route_with_activity_label() {
    assert!(CANVAS_TOOLS.contains(&"canvas_media_transcribe"));
    let all = descriptors();
    let tx = all
        .iter()
        .find(|d| d.name == "canvas_media_transcribe")
        .expect("canvas_media_transcribe descriptor missing");
    assert_eq!(tx.effect, Effect::External);
    assert_eq!(tx.class, ToolClass::Parked);
    assert_eq!(tx.timeout_ms, Some(15_000));
    assert_eq!(tx.input_schema["additionalProperties"], json!(false));

    assert!(matches!(kind("canvas_media_transcribe"), Some(Kind::Video)));
    assert_eq!(
        descriptor_effect("canvas_media_transcribe"),
        Some(Effect::External)
    );
    assert_eq!(
        activity_label("canvas_media_transcribe"),
        Some("Transcribing audio")
    );
}

#[test]
fn parse_transcribe_args_requires_exactly_one_of_node_or_clip() {
    let by_clip = parse_transcribe_args(&map(json!({
        "canvas": "cp_1",
        "clip": "clip_voice_1",
        "model": "openrouter:openai/whisper-large-v3",
        "language": "en",
        "to_captions": true
    })))
    .unwrap();
    assert_eq!(by_clip.clip.as_deref(), Some("clip_voice_1"));
    assert_eq!(by_clip.node, None);
    assert_eq!(by_clip.to_captions, Some(true));

    let by_node = parse_transcribe_args(&map(json!({
        "canvas": "cp_1",
        "node": "14:2"
    })))
    .unwrap();
    assert_eq!(by_node.node.as_deref(), Some("14:2"));
    assert_eq!(by_node.clip, None);

    for bad in [
        json!({"canvas": "cp_1"}),
        json!({"canvas": "cp_1", "node": "14:2", "clip": "clip_1"}),
        json!({"canvas": "cp_1", "clip": ""}),
        json!({"canvas": "cp_1", "node": "x".repeat(129)}),
        json!({"canvas": "cp_1", "clip": "c1", "language": ""}),
    ] {
        assert!(parse_transcribe_args(&map(bad.clone())).is_err(), "{bad}");
    }
}

#[test]
fn public_status_forwards_words_language_and_caption_clip_for_transcribe() {
    let pub_out = public_status(json!({
        "kind": "transcribe",
        "state": "done",
        "done": 1,
        "total": 1,
        "elapsedS": 4,
        "items": [],
        "language": "en",
        "captionClipId": "cap_1",
        "words": [{"ms": 0, "dur": 400, "text": "Hello"}]
    }));
    assert_eq!(
        pub_out,
        json!({
            "kind": "transcribe",
            "state": "done",
            "done": 1,
            "total": 1,
            "elapsed_s": 4,
            "items": [],
            "language": "en",
            "caption_clip": "cap_1",
            "words": [{"ms": 0, "dur": 400, "text": "Hello"}]
        })
    );
}

#[test]
fn read_only_grant_refusal_activity_event_and_public_begin_clip_work() {
    use exec_daemon::wire::{WireToolAccount, WireToolContext, WireToolPrincipal};
    use std::sync::Mutex;

    assert!(super::args::check_write_allowed(true).is_err());
    assert!(super::args::check_write_allowed(false).is_ok());

    let seen: Mutex<Vec<Value>> = Mutex::new(Vec::new());
    let sink = |_: &str, value: Value| seen.lock().unwrap().push(value);
    let ctx = WireToolContext {
        external_owner: None,
        call_id: "call-tx-1".into(),
        principal: WireToolPrincipal::Canvas {
            user_id: "user-1".into(),
            account_epoch: 1,
            thread_id: "thread-1".into(),
            project_id: "cp_1".into(),
            run_id: "run-1".into(),
            harness_session_id: "hs-1".into(),
            capability_id: "cap-1".into(),
        },
        account: WireToolAccount {
            user_id: "user-1".into(),
            epoch: 1,
        },
        workspace_path: None,
    };
    assert!(crate::studio::mcp::activity::publish_activity(
        &sink,
        &ctx,
        "canvas_media_transcribe",
        crate::studio::mcp::activity::ActivityState::Started
    ));
    assert_eq!(seen.lock().unwrap()[0]["effect"], "external");

    let begin_out = crate::studio::mcp::generation_call::public_begin(&json!({
        "generationId": "gen_1",
        "placeholders": ["12:1"],
        "filled": [],
        "clip": "clip_pending_1"
    }));
    assert_eq!(begin_out["clip"], "clip_pending_1");
}

#[test]
fn music_voice_skill_teaches_mix_numbers_and_transcribe_call() {
    let skill_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("crates/exec-domain/src/orchestration/skills/video_guide/music-voice.md");
    let contents = std::fs::read_to_string(&skill_path).unwrap();
    assert!(contents.lines().count() < 120);
    for needle in [
        "-14",
        "-12",
        "150",
        "400",
        "fadeOutF",
        "canvas_media_transcribe",
        "to_captions",
    ] {
        assert!(contents.contains(needle), "music-voice.md missing {needle}");
    }
    assert!(!contents.contains("fadeOutMs: 1000"));
}
