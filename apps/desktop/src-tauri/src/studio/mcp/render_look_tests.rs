//! Fail-before-fix conformance tests for SL16 descriptors, policy, and `video_timeline_look` (`08-mcp-tools.md`).

use std::time::Duration;

use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::external::ExternalPolicy;
use exec_mcp_protocol::limits::MAX_IMAGE_BYTES;
use exec_mcp_protocol::tool::{call_result, Effect, ErrorCode, ToolClass};
use serde_json::{json, Map, Value};

use super::activity::{activity_label, descriptor_effect};
use super::identity::call_deadline_for_tool;
use super::provider::strict_top_level;
use super::route::{kind, Kind, TOOLS};
use super::schemas::descriptors;
use super::video_call::check_write_allowed;
use super::video_timeline_look::{
    build_timeline_look_output, clamp_look_schedule, parse_timeline_look_args,
};
use crate::studio::video::contact_sheet::{
    build_contact_sheet, LabeledFrame, MAX_CONTACT_SHEET_JPEG_BYTES,
};
use crate::studio::video::helper_call::BUSY_RENDER_MESSAGE;

fn map(v: Value) -> Map<String, Value> {
    v.as_object().unwrap().clone()
}

#[test]
fn sl16_descriptors_routes_deadlines_classes_read_only_policy_and_24kb_budget_hold() {
    assert_eq!(TOOLS.len(), 44);
    for tool in [
        "video_timeline_look",
        "video_render_start",
        "video_render_status",
        "video_render_cancel",
    ] {
        assert!(TOOLS.contains(&tool), "missing {tool} in CANVAS_TOOLS");
        assert!(matches!(kind(tool), Some(Kind::Video)), "{tool} route");
        assert!(activity_label(tool).is_some(), "{tool} activity label");
    }

    let catalog = descriptors();
    let find = |name: &str| {
        catalog
            .iter()
            .find(|d| d.name == name)
            .unwrap_or_else(|| panic!("missing descriptor {name}"))
    };

    let look = find("video_timeline_look");
    look.validate().unwrap();
    assert_eq!(look.effect, Effect::Read);
    assert_eq!(look.timeout_ms, Some(60_000));
    assert_eq!(look.max_in_flight, Some(1));
    assert_eq!(look.class, ToolClass::Parked);
    assert_eq!(look.input_schema["required"], json!(["canvas", "times"]));
    assert_eq!(look.input_schema["additionalProperties"], json!(false));
    assert!(look.input_schema["properties"].get("run_id").is_none());

    let start = find("video_render_start");
    start.validate().unwrap();
    assert_eq!(start.effect, Effect::External);
    assert_eq!(start.timeout_ms, Some(15_000));
    assert_eq!(start.max_in_flight, Some(1));
    assert_eq!(start.class, ToolClass::Call);
    assert_eq!(start.input_schema["required"], json!(["canvas"]));
    assert_eq!(start.input_schema["additionalProperties"], json!(false));
    assert!(start.input_schema["properties"].get("folder").is_none());
    assert!(start.input_schema["properties"].get("path").is_none());

    let status = find("video_render_status");
    status.validate().unwrap();
    assert_eq!(status.effect, Effect::Read);
    assert_eq!(status.timeout_ms, Some(30_000));
    assert_eq!(status.class, ToolClass::Parked);
    assert_eq!(status.input_schema["required"], json!(["canvas", "job"]));
    assert!(status.input_schema["properties"].get("run_id").is_none());

    let cancel = find("video_render_cancel");
    cancel.validate().unwrap();
    assert_eq!(cancel.effect, Effect::Write);
    assert_eq!(cancel.timeout_ms, Some(15_000));
    assert_eq!(cancel.class, ToolClass::Call);
    assert_eq!(cancel.input_schema["required"], json!(["canvas", "job"]));

    assert_eq!(
        descriptor_effect("video_render_start"),
        Some(Effect::External)
    );
    assert_eq!(descriptor_effect("video_render_status"), Some(Effect::Read));
    assert_eq!(
        descriptor_effect("video_render_cancel"),
        Some(Effect::Write)
    );
    assert_eq!(descriptor_effect("video_timeline_look"), Some(Effect::Read));

    let until = call_deadline_for_tool("video_timeline_look", Duration::from_secs(60), None, 0)
        .expect("deadline");
    assert!(until.saturating_duration_since(std::time::Instant::now()) >= Duration::from_secs(55));

    let ro_policy = ExternalPolicy {
        toolsets: vec!["canvas".into()],
        allow_write: false,
        allow_external: false,
        personal_memory: false,
    };
    assert!(ro_policy.allows_tool(look));
    assert!(ro_policy.allows_tool(status));
    assert!(!ro_policy.allows_tool(start));
    assert!(!ro_policy.allows_tool(cancel));
    assert!(check_write_allowed(true).is_err());

    assert!(strict_top_level(
        "video_render_start",
        json!({"canvas": "cp_1", "folder": "/tmp"})
    )
    .is_err());
    assert!(strict_top_level(
        "video_timeline_look",
        json!({"canvas": "cp_1", "times": [0.0], "url": "https://evil.example"})
    )
    .is_err());

    let video_tools: Vec<_> = catalog
        .iter()
        .filter(|d| {
            (d.name.starts_with("canvas_") || d.name.starts_with("video_"))
                && activity_label(&d.name).is_some()
        })
        .collect();
    assert_eq!(video_tools.len(), 18);
    assert!(serde_json::to_vec(&video_tools).unwrap().len() <= 24 * 1024);
}

#[test]
fn timeline_look_validation_640kib_cap_and_busy_and_agent_busy_errors() {
    let ok = parse_timeline_look_args(&map(
        json!({"canvas": "cp_1", "times": [0.0, 1.5, 3.0], "width": 640}),
    ))
    .unwrap();
    assert_eq!(ok.times, vec![0.0, 1.5, 3.0]);
    assert_eq!(ok.width, 640);

    for bad in [
        json!({"canvas": "cp_1"}),
        json!({"canvas": "cp_1", "times": []}),
        json!({"canvas": "cp_1", "times": [0, 1, 2, 3, 4, 5, 6]}),
        json!({"canvas": "cp_1", "times": [-0.5]}),
        json!({"canvas": "cp_1", "times": [1.0], "width": 0}),
        json!({"canvas": "cp_1", "times": [1.0], "width": 961}),
    ] {
        assert!(
            parse_timeline_look_args(&map(bad.clone())).is_err(),
            "expected bad look args to fail: {bad}"
        );
    }

    let (clamped, labels) = clamp_look_schedule(&[0.0, 2.0, 99.0], 90, 30);
    assert_eq!(clamped.len(), 3);
    assert!((clamped[2] - (89.0 / 30.0)).abs() < 1e-4);
    assert_eq!(labels.len(), 3);

    let png_1x1: Vec<u8> = base64::Engine::decode(
        &base64::engine::general_purpose::STANDARD,
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
    )
    .unwrap();
    let frames: Vec<LabeledFrame> = (0..6)
        .map(|i| LabeledFrame {
            png_bytes: png_1x1.clone(),
            label: format!("{i}.00s"),
        })
        .collect();
    let sheet = build_contact_sheet(&frames, MAX_CONTACT_SHEET_JPEG_BYTES).unwrap();
    assert!(sheet.jpeg_bytes.len() <= MAX_CONTACT_SHEET_JPEG_BYTES);
    let out = build_timeline_look_output(clamped, 90, sheet);
    let img = out.image.as_ref().expect("image attached");
    assert_eq!(img.mime_type, "image/jpeg");
    assert!(img.data.len() <= MAX_IMAGE_BYTES);
    let wire = call_result(&Ok(out));
    assert_eq!(wire["isError"], json!(false));

    let busy_err = super::errors::tool(&ServiceError::new("busy", BUSY_RENDER_MESSAGE, true));
    assert_eq!(busy_err.code, ErrorCode::Busy);
    assert_eq!(busy_err.message, BUSY_RENDER_MESSAGE);

    let agent_busy_err = super::errors::tool(&ServiceError::new(
        "agent_busy",
        "The agent is still editing the timeline.",
        true,
    ));
    assert_eq!(agent_busy_err.code, ErrorCode::Busy);
    assert_eq!(
        agent_busy_err.message,
        "The agent is still editing the timeline."
    );
    assert_eq!(
        agent_busy_err.details,
        Some(json!({"reason": "agent_busy"}))
    );

    let mem_err = super::errors::tool(&ServiceError::new(
        "not_enough_memory",
        "Not enough free memory.",
        false,
    ));
    assert_eq!(mem_err.code, ErrorCode::ToolFailed);
    assert_eq!(
        mem_err.details,
        Some(json!({"reason": "not_enough_memory"}))
    );
}
