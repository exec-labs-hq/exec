//! Fail-before-fix conformance tests for SL14 `canvas_motion_check` (`08-mcp-tools.md`, `14` s5, `03` s8).

use std::time::Duration;

use exec_domain::orchestration::skills::skill_files;
use exec_mcp_protocol::limits::MAX_IMAGE_BYTES;
use exec_mcp_protocol::tool::{call_result, Effect, ToolClass};
use serde_json::{json, Map, Value};

use super::activity::{activity_label, descriptor_effect};
use super::identity::call_deadline_for_tool;
use super::provider::strict_top_level;
use super::route::{kind, Kind, TOOLS};
use super::schemas::descriptors;
use super::video_motion_check::{
    build_motion_check_output, build_sample_schedule, parse_motion_check_args,
};
use crate::studio::video::contact_sheet::{ContactSheet, MAX_CONTACT_SHEET_JPEG_BYTES};
use crate::studio::video::helper_call::{CheckFinding, MAX_CHECK_FINDINGS};

fn map(v: Value) -> Map<String, Value> {
    v.as_object().unwrap().clone()
}

#[test]
fn canvas_motion_check_descriptor_routing_activity_and_24kb_budget_hold() {
    assert_eq!(TOOLS.len(), 37);
    assert!(TOOLS.contains(&"canvas_motion_check"));
    assert!(matches!(kind("canvas_motion_check"), Some(Kind::Video)));
    assert_eq!(
        activity_label("canvas_motion_check"),
        Some("Checking motion graphic")
    );
    assert_eq!(descriptor_effect("canvas_motion_check"), Some(Effect::Read));

    let catalog = descriptors();
    let mc = catalog
        .iter()
        .find(|d| d.name == "canvas_motion_check")
        .expect("canvas_motion_check descriptor");
    mc.validate().expect("descriptor validates");
    assert_eq!(mc.effect, Effect::Read);
    assert_eq!(mc.timeout_ms, Some(60_000));
    assert_eq!(mc.max_in_flight, Some(1));
    assert_eq!(mc.class, ToolClass::Parked);
    assert_eq!(mc.input_schema["required"], json!(["canvas", "clip"]));
    assert_eq!(mc.input_schema["additionalProperties"], json!(false));
    assert!(
        mc.input_schema["properties"].get("run_id").is_none(),
        "read tool must not claim run_id"
    );
    assert_eq!(mc.input_schema["properties"]["at"]["maxItems"], json!(6));
    assert_eq!(
        mc.input_schema["properties"]["at"]["items"]["minimum"],
        json!(0.0)
    );
    assert_eq!(
        mc.input_schema["properties"]["at"]["items"]["maximum"],
        json!(1.0)
    );

    // 60s tool receives full 60s deadline (not clamped to 42s)
    let until = call_deadline_for_tool("canvas_motion_check", Duration::from_secs(60), None, 0)
        .expect("deadline ok");
    assert!(until.saturating_duration_since(std::time::Instant::now()) >= Duration::from_secs(55));

    let video_tools: Vec<_> = catalog
        .into_iter()
        .filter(|d| {
            matches!(
                d.name.as_str(),
                "canvas_media_probe"
                    | "canvas_media_frame"
                    | "canvas_timeline_read"
                    | "canvas_timeline_edit"
                    | "canvas_generate_audio"
                    | "canvas_media_transcribe"
                    | "canvas_motion_write"
                    | "canvas_motion_blocks"
                    | "canvas_motion_check"
            )
        })
        .collect();
    assert_eq!(video_tools.len(), 9);
    assert!(serde_json::to_vec(&video_tools).unwrap().len() <= 24 * 1024);

    // Top-level strictness rejects unknown keys and path/url fields
    assert!(strict_top_level(
        "canvas_motion_check",
        json!({"canvas": "cp_1", "clip": "c_m1", "at": [0.0, 0.5, 1.0]})
    )
    .is_ok());
    assert!(strict_top_level(
        "canvas_motion_check",
        json!({"canvas": "cp_1", "clip": "c_m1", "path": "/etc/passwd"})
    )
    .is_err());
}

#[test]
fn motion_check_arg_validation_sample_schedule_and_structured_jpeg_output_conformance() {
    let default_args =
        parse_motion_check_args(&map(json!({"canvas": "cp_1", "clip": "c_mot1"}))).unwrap();
    assert_eq!(default_args.clip, "c_mot1");
    assert!(default_args.at.is_none());

    let custom_args = parse_motion_check_args(&map(
        json!({"canvas": "cp_1", "clip": "c_mot1", "at": [0.0, 0.25, 0.5, 1.0]}),
    ))
    .unwrap();
    assert_eq!(custom_args.at, Some(vec![0.0, 0.25, 0.5, 1.0]));

    for bad in [
        json!({"canvas": "cp_1"}),
        json!({"canvas": "cp_1", "clip": ""}),
        json!({"canvas": "cp_1", "clip": "x".repeat(65)}),
        json!({"canvas": "cp_1", "clip": "../escape"}),
        json!({"canvas": "cp_1", "clip": "c_1", "at": []}),
        json!({"canvas": "cp_1", "clip": "c_1", "at": [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6]}),
        json!({"canvas": "cp_1", "clip": "c_1", "at": [-0.01]}),
        json!({"canvas": "cp_1", "clip": "c_1", "at": [1.01]}),
        json!({"canvas": "cp_1", "clip": "c_1", "at": ["0.5"]}),
    ] {
        assert!(
            parse_motion_check_args(&map(bad.clone())).is_err(),
            "expected bad args to fail: {bad}"
        );
    }

    // Default schedule: 0%, 33%, 66%, and last frame minus 1 (frame 89 of 90 at 30fps = 2.9667s)
    let sched = build_sample_schedule(90, 30, None);
    assert_eq!(sched.progress.len(), 4);
    assert!((sched.progress[0] - 0.0).abs() < 1e-6);
    assert!((sched.progress[1] - 0.33).abs() < 1e-6);
    assert!((sched.progress[2] - 0.66).abs() < 1e-6);
    assert!((sched.times_s[3] - (89.0 / 30.0)).abs() < 1e-4);
    assert_eq!(sched.labels.len(), 4);

    // Output combines static + layout findings capped at <= 50 + 1 image/jpeg <= 640 KiB base64
    let static_findings =
        vec![json!({"level": "warn", "code": "exec_param_unused", "message": "Unused param."})];
    let layout_findings: Vec<CheckFinding> = (0..55)
        .map(|i| CheckFinding {
            level: if i == 0 { "error" } else { "warn" }.into(),
            code: "text_overflow".into(),
            time: 0.33,
            selector: Some("#h".into()),
            message: format!("Overflow {i}"),
        })
        .collect();
    let fake_jpeg = vec![0xFF, 0xD8, 0xFF, 0xD9];
    assert!(fake_jpeg.len() <= MAX_CONTACT_SHEET_JPEG_BYTES);
    let sheet = ContactSheet {
        jpeg_bytes: fake_jpeg,
        width: 640,
        height: 360,
        columns: 2,
        rows: 2,
    };
    let output = build_motion_check_output(
        "c_mot1",
        90,
        &sched,
        static_findings,
        layout_findings,
        sheet,
    )
    .expect("builds output");
    assert_eq!(output.value["clip"], json!("c_mot1"));
    assert_eq!(output.value["duration_f"], json!(90));
    assert_eq!(
        output.value["findings"].as_array().unwrap().len(),
        MAX_CHECK_FINDINGS
    );
    let img = output.image.as_ref().expect("contact sheet attached");
    assert_eq!(img.mime_type, "image/jpeg");
    assert!(img.data.len() <= MAX_IMAGE_BYTES);

    let wire = call_result(&Ok(output));
    assert_eq!(wire["isError"], json!(false));
    assert_eq!(wire["content"].as_array().unwrap().len(), 2);
    assert_eq!(wire["content"][1]["type"], json!("image"));
    assert_eq!(wire["content"][1]["mimeType"], json!("image/jpeg"));
}

#[test]
fn motion_md_documents_canvas_motion_check_loop_within_120_lines() {
    let files = skill_files("exec-video-guide").expect("skill exists");
    let motion = files
        .iter()
        .find(|f| f.path == "motion.md")
        .expect("motion.md exists");
    let line_count = motion.contents.lines().count();
    assert!(
        line_count < 120,
        "motion.md lines={line_count} must be < 120"
    );
    assert!(motion.contents.contains("canvas_motion_check"));
    assert!(motion.contents.contains("text_overflow"));
    assert!(motion.contents.contains("unsafe_zone"));

    let busy_err = super::errors::tool(&exec_domain::reliability::ServiceError::new(
        "busy",
        crate::studio::video::helper_call::BUSY_RENDER_MESSAGE,
        true,
    ));
    assert_eq!(busy_err.code, exec_mcp_protocol::tool::ErrorCode::Busy);
    assert_eq!(
        busy_err.message,
        crate::studio::video::helper_call::BUSY_RENDER_MESSAGE
    );
}
