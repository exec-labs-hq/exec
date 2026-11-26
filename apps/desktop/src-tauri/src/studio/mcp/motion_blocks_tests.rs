//! Fail-before-fix conformance tests for SL13 `video_motion_blocks` and skill chapters `motion-blocks.md` + `ui-demo.md`.
use exec_domain::orchestration::skills::{skill_body, skill_files};
use exec_mcp_protocol::tool::Effect;
use serde_json::{json, Map, Value};

use super::activity::{activity_label, descriptor_effect};
use super::host_call::envelope;
use super::identity::Authority;
use super::provider::strict_top_level;
use super::route::{kind, route, Kind, TOOLS};
use super::schemas::descriptors;

fn map(value: Value) -> Map<String, Value> {
    value.as_object().expect("json object").clone()
}

fn test_authority() -> Authority {
    Authority {
        thread_id: "thread-1".into(),
        worktree: "/tmp/wt".into(),
        roots: vec!["/tmp/wt".into()],
        actor: "agent:mcp:session-1".to_owned(),
        run_id: None,
        account_epoch: 1,
        expires_at_ms: None,
    }
}

#[test]
fn canvas_motion_blocks_is_registered_read_only_bounded_to_50_and_within_24_kb_budget() {
    assert_eq!(TOOLS.len(), 41);
    assert!(TOOLS.contains(&"video_motion_blocks"));
    assert!(matches!(kind("video_motion_blocks"), Some(Kind::Host)));

    let catalog = descriptors();
    let mb = catalog
        .iter()
        .find(|d| d.name == "video_motion_blocks")
        .expect("video_motion_blocks descriptor");
    assert_eq!(mb.effect, Effect::Read);
    assert_eq!(mb.timeout_ms, Some(15_000));
    assert_eq!(mb.input_schema["properties"]["limit"]["maximum"], json!(50));
    assert_eq!(mb.input_schema["required"], json!(["canvas"]));
    assert_eq!(
        activity_label("video_motion_blocks"),
        Some("Listing motion blocks")
    );
    assert_eq!(descriptor_effect("video_motion_blocks"), Some(Effect::Read));

    let ok_args = json!({
        "canvas": "cp_1",
        "family": "brand",
        "query": "card",
        "limit": 50
    });
    let checked = strict_top_level("video_motion_blocks", ok_args).expect("top-level ok");
    let plan = route("video_motion_blocks", &checked).expect("route ok");
    assert!(!plan.mutating);
    let (op, env) = envelope(&plan, "cp_1", &test_authority());
    assert_eq!(op, "tool.call");
    assert_eq!(env["tool"], "video_motion_blocks");
    assert_eq!(env["args"]["limit"], json!(50));

    for bad in [
        json!({"canvas": "cp_1", "limit": 0}),
        json!({"canvas": "cp_1", "limit": 51}),
        json!({"canvas": "cp_1", "family": "unknown_family"}),
        json!({"canvas": "cp_1", "query": ""}),
        json!({"canvas": "cp_1", "query": "a".repeat(257)}),
    ] {
        assert!(
            route("video_motion_blocks", &map(bad.clone())).is_err(),
            "expected bad motion_blocks input to fail: {bad}"
        );
    }
}

#[test]
fn video_guide_publishes_motion_blocks_md_and_ui_demo_md_with_12_blocks_and_steps() {
    let files = skill_files("exec-video-guide").expect("exec-video-guide registered");
    let entry = skill_body("exec-video-guide").expect("SKILL.md");
    assert!(entry.contains("motion-blocks.md"));
    assert!(entry.contains("ui-demo.md"));
    assert!(entry.contains("video_motion_blocks"));

    let blocks_doc = files
        .iter()
        .find(|f| f.path == "motion-blocks.md")
        .expect("motion-blocks.md published")
        .contents;
    assert!(blocks_doc.contains("21 built-in"));
    for block_id in [
        "title-kinetic",
        "title-stack",
        "lower-third-bar",
        "stat-countup",
        "bar-chart",
        "quote-card",
        "logo-sting",
        "end-card",
        "ui-demo",
        "callout-ring",
        "transition-wipe-bar",
        "progress-bar",
        "bg-mesh",
        "bg-night",
        "card-prompt",
        "graph-flow",
        "chat-thread",
        "interface-showcase",
        "flight-path",
        "glass-shard-title",
        "aurora-curtain",
    ] {
        assert!(
            blocks_doc.contains(block_id),
            "motion-blocks.md missing {block_id}"
        );
    }
    let uidemo_doc = files
        .iter()
        .find(|f| f.path == "ui-demo.md")
        .expect("ui-demo.md published")
        .contents;
    for topic in [
        "data-name",
        "exec_uidemo_target_not_found",
        "move",
        "click",
        "type",
        "scroll",
        "zoom",
        "highlight",
        "callout-ring",
    ] {
        assert!(uidemo_doc.contains(topic), "ui-demo.md missing {topic}");
    }
}
