//! The scripted cross-tool flow of `08-mcp-tools.md` section 7: `generate_audio -> timeline_edit -> motion_write ->
//! motion_check -> timeline_look -> render_start -> render_status`. Every step is validated by the same strict
//! top-level gate the provider uses, routed, labelled, and the render half runs through the real job registry
//! with fixture outputs, asserting every state and that a path never reaches the agent.
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::activity::{activity_label, descriptor_effect};
use super::provider::strict_top_level;
use super::route::{kind, Kind};
use super::video_render::{
    build_render_status_value, parse_render_start_args, parse_render_status_args,
    wait_for_scoped_render_status,
};
use crate::studio::video::job::registry::{ExportOutputInfo, JobRegistry, KeepAwakeBackend};
use crate::studio::video::job::state::JobState;
use exec_mcp_protocol::tool::Effect;

struct Awake;
impl KeepAwakeBackend for Awake {
    fn set(&self, _active: bool) -> bool {
        true
    }
}

fn map(value: &Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

#[tokio::test]
async fn generate_edit_motion_check_look_render_status_flow_runs_every_state() {
    let steps: Vec<(&str, Value, Effect)> = vec![
        (
            "canvas_generate_audio",
            json!({"canvas":"cp_1","kind":"music","prompt":"calm pulse, instrumental","params":{"length_s":17},"place":{"track":"m_bed","start":0}}),
            Effect::External,
        ),
        (
            "canvas_timeline_edit",
            json!({"canvas":"cp_1","ops":[{"op":"track_add","id":"t_motion","kind":"motion","name":"Motion"}]}),
            Effect::Write,
        ),
        (
            "canvas_motion_write",
            json!({"canvas":"cp_1","from_block":"title-kinetic","params":{"text":"Hello"},"place":{"track":"t_motion","start":0,"dur":90}}),
            Effect::Write,
        ),
        (
            "canvas_motion_check",
            json!({"canvas":"cp_1","clip":"c_title"}),
            Effect::Read,
        ),
        (
            "canvas_timeline_look",
            json!({"canvas":"cp_1","times":[0,1.5,2.9]}),
            Effect::Read,
        ),
        (
            "canvas_render_start",
            json!({"canvas":"cp_1","size":"1080p","quality":"draft"}),
            Effect::External,
        ),
        (
            "canvas_render_status",
            json!({"canvas":"cp_1","job":"exp_flow","wait_s":1}),
            Effect::Read,
        ),
    ];
    for (tool, args, effect) in &steps {
        strict_top_level(tool, args.clone()).unwrap_or_else(|e| panic!("{tool}: {}", e.message));
        assert!(kind(tool).is_some(), "{tool} routes");
        assert_eq!(descriptor_effect(tool), Some(*effect), "{tool} effect");
        assert!(activity_label(tool).is_some(), "{tool} label");
        let mut bad = args.clone();
        bad["unexpected"] = json!(true);
        assert!(
            strict_top_level(tool, bad).is_err(),
            "{tool} refuses unknown fields"
        );
    }
    assert!(matches!(kind("canvas_render_start"), Some(Kind::Video)));

    let start = parse_render_start_args(&map(&steps[5].1)).unwrap();
    assert_eq!(
        (start.size.as_str(), start.quality.as_str()),
        ("1080p", "draft")
    );
    let status = parse_render_status_args(&map(&steps[6].1)).unwrap();
    assert_eq!(status.job, "exp_flow");

    let registry = JobRegistry::new(Arc::new(Awake));
    let guard = registry
        .start_heavy_scoped("exp_flow", Some(3), Some("cp_1"), Some("run_flow"))
        .unwrap();
    let mut seen = Vec::new();
    for state in [JobState::Preparing, JobState::Encoding] {
        guard.transition(state).unwrap();
        let snap = wait_for_scoped_render_status(&registry, "exp_flow", "cp_1", 3, 0.0)
            .await
            .unwrap();
        seen.push(
            build_render_status_value(&snap)["state"]
                .as_str()
                .unwrap()
                .to_owned(),
        );
    }
    assert_eq!(seen, ["running", "running"]);
    guard.transition(JobState::Verifying).unwrap();
    guard.transition(JobState::Saving).unwrap();
    guard
        .finish_detailed(
            JobState::Done,
            None,
            Some(ExportOutputInfo {
                handle: "a".repeat(64),
                project_id: "cp_1".into(),
                file_name: "flow.mp4".into(),
                bytes: 1_000_000,
                duration_ms: 3_000,
                plan_hash: "0".repeat(64),
                loudness: None,
            }),
            None,
        )
        .unwrap();
    let done = wait_for_scoped_render_status(&registry, "exp_flow", "cp_1", 3, 0.0)
        .await
        .unwrap();
    let value = build_render_status_value(&done);
    assert_eq!(value["state"], "done");
    assert_eq!(value["output"]["name"], "flow.mp4");
    assert!(!value.to_string().contains('/'));
    // The heavy slot is free again after the terminal state: the next render starts.
    drop(guard);
    assert!(registry
        .start_heavy_scoped("exp_next", Some(3), Some("cp_1"), None)
        .is_ok());
}
