//! Conformance tests for SL05 timeline MCP tools, door routing, and schema validation.
use exec_mcp_protocol::tool::Effect;
use serde_json::{json, Map, Value};

use super::host_call::envelope;
use super::identity::Authority;
use super::provider::strict_top_level;
use super::route::{kind, route, Call, Kind, TOOLS};
use super::schemas::descriptors;

fn map(value: Value) -> Map<String, Value> {
    value.as_object().expect("json object").clone()
}

fn test_authority(run: Option<&str>) -> Authority {
    Authority {
        thread_id: "thread-1".into(),
        worktree: "/tmp/wt".into(),
        roots: vec!["/tmp/wt".into()],
        actor: run.map_or("agent:mcp:session-1".to_owned(), |r| format!("agent:{r}")),
        run_id: run.map(str::to_owned),
        account_epoch: 1,
        expires_at_ms: None,
    }
}

#[test]
fn catalog_has_37_tools_and_video_descriptors_stay_within_24_kb() {
    assert_eq!(TOOLS.len(), 37);
    assert!(TOOLS.contains(&"canvas_timeline_read"));
    assert!(TOOLS.contains(&"canvas_timeline_edit"));
    assert!(TOOLS.contains(&"canvas_generate_audio"));
    assert!(TOOLS.contains(&"canvas_media_transcribe"));
    assert!(TOOLS.contains(&"canvas_motion_write"));
    assert!(TOOLS.contains(&"canvas_motion_blocks"));
    assert!(TOOLS.contains(&"canvas_motion_check"));
    assert!(!TOOLS.contains(&"timeline_verify"));

    let catalog = descriptors();
    assert_eq!(catalog.len(), 37);
    assert!(catalog.iter().all(|d| d.name != "timeline_verify"));

    let read = catalog
        .iter()
        .find(|d| d.name == "canvas_timeline_read")
        .expect("canvas_timeline_read descriptor");
    assert_eq!(read.effect, Effect::Read);
    assert_eq!(read.timeout_ms, Some(15_000));

    let edit = catalog
        .iter()
        .find(|d| d.name == "canvas_timeline_edit")
        .expect("canvas_timeline_edit descriptor");
    assert_eq!(edit.effect, Effect::Write);
    assert_eq!(edit.timeout_ms, Some(15_000));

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
    let bytes = serde_json::to_vec(&video_tools).unwrap();
    assert!(
        bytes.len() <= 24 * 1024,
        "video descriptors exceeded 24 KB budget: {} bytes",
        bytes.len()
    );
}

#[test]
fn timeline_read_and_edit_validate_good_and_bad_inputs_and_route_to_host() {
    assert!(matches!(kind("canvas_timeline_read"), Some(Kind::Host)));
    assert!(matches!(kind("canvas_timeline_edit"), Some(Kind::Host)));
    assert!(kind("timeline_verify").is_none());

    for good in [
        json!({"canvas": "cp_1"}),
        json!({"canvas": "cp_1", "include": ["settings", "tracks", "clips"], "from_f": 0, "to_f": 300, "limit": 400}),
    ] {
        let checked = strict_top_level("canvas_timeline_read", good).expect("top-level ok");
        let plan = route("canvas_timeline_read", &checked).expect("route ok");
        assert!(!plan.mutating);
        let (op, env) = envelope(&plan, "cp_1", &test_authority(Some("run-1")));
        assert_eq!(op, "tool.call");
        assert_eq!(env["tool"], "canvas_timeline_read");
        assert!(env.get("runId").is_none());
    }

    assert!(strict_top_level(
        "canvas_timeline_read",
        json!({"canvas": "cp_1", "run_id": "r1"})
    )
    .is_err());
    for bad in [
        json!({"canvas": "cp_1", "limit": 0}),
        json!({"canvas": "cp_1", "limit": 401}),
        json!({"canvas": "cp_1", "from_f": -1}),
        json!({"canvas": "cp_1", "to_f": -5}),
        json!({"canvas": "cp_1", "from_f": 100, "to_f": 50}),
        json!({"canvas": "cp_1", "from_f": "0"}),
        json!({"canvas": "cp_1", "include": []}),
        json!({"canvas": "cp_1", "include": ["invalid"]}),
        json!({"canvas": "cp_1", "include": ["clips", "clips"]}),
    ] {
        assert!(
            route("canvas_timeline_read", &map(bad.clone())).is_err(),
            "expected bad read input to fail: {bad}"
        );
    }

    let one_op = json!({
        "canvas": "cp_1",
        "run_id": "run-1",
        "ops": [{"op": "track_add", "kind": "video", "name": "Shots"}]
    });
    let checked = strict_top_level("canvas_timeline_edit", one_op).expect("top-level ok");
    let plan = route("canvas_timeline_edit", &checked).expect("route ok");
    assert!(plan.mutating);
    let (op, env) = envelope(&plan, "cp_1", &test_authority(Some("run-1")));
    assert_eq!(op, "tool.call");
    assert_eq!(env["tool"], "canvas_timeline_edit");
    assert_eq!(env["runId"], "run-1");

    let sixty_four: Vec<_> = (0..64)
        .map(|i| json!({"op": "track_remove", "id": format!("t_{i}")}))
        .collect();
    assert!(route(
        "canvas_timeline_edit",
        &map(json!({"canvas": "cp_1", "ops": sixty_four}))
    )
    .is_ok());

    // Motion `end-card` `params.url` on `place` and `set` must route cleanly.
    assert!(route(
        "canvas_timeline_edit",
        &map(json!({
            "canvas": "cp_1",
            "ops": [
                {"op": "place", "track": "m_1", "start": 0, "clip": {"type": "motion", "dur": 90, "params": {"url": "exec.so", "cta": "Open"}}},
                {"op": "set", "id": "c_1", "patch": {"params": {"url": "exec.so/docs", "count": 2, "visible": true}}}
            ]
        }))
    )
    .is_ok());

    let sixty_five: Vec<_> = (0..65)
        .map(|i| json!({"op": "track_remove", "id": format!("t_{i}")}))
        .collect();
    for bad in [
        json!({"canvas": "cp_1"}),
        json!({"canvas": "cp_1", "ops": []}),
        json!({"canvas": "cp_1", "ops": sixty_five}),
        json!({"canvas": "cp_1", "ops": ["bad"]}),
        json!({"canvas": "cp_1", "ops": [{}]}),
        json!({"canvas": "cp_1", "ops": [{"op": "not_an_op"}]}),
        json!({"canvas": "cp_1", "ops": [{"op": "place", "path": "/etc/hosts"}]}),
        json!({"canvas": "cp_1", "ops": [{"op": "replace_source", "id": "c_1", "src": {"url": "https://evil.example/v.mp4"}}]}),
        json!({"canvas": "cp_1", "ops": [{"op": "set", "id": "c_1", "patch": {"params": {"url": {"bad": 1}}}}]}),
    ] {
        assert!(
            route("canvas_timeline_edit", &map(bad.clone())).is_err(),
            "expected bad edit input to fail: {bad}"
        );
    }
}

#[test]
fn door_tool_timeline_verify_routes_via_canvas_call_and_timeline_category() {
    assert!(route("timeline_verify", &map(json!({"canvas": "cp_1"}))).is_err());

    let cat = route(
        "canvas_tools",
        &map(json!({"canvas": "cp_1", "category": "timeline"})),
    )
    .unwrap();
    assert!(!cat.mutating);
    let Call::Tool { tool, args } = cat.call else {
        panic!("expected tool_catalog call");
    };
    assert_eq!(
        (tool, args),
        ("tool_catalog", json!({"category": "timeline"}))
    );

    let verify = route(
        "canvas_call",
        &map(json!({"canvas": "cp_1", "name": "timeline_verify", "args": {}})),
    )
    .unwrap();
    assert!(!verify.mutating);
    let (op, env) = envelope(&verify, "cp_1", &test_authority(Some("run-1")));
    assert_eq!(op, "tool.call");
    assert_eq!(env["tool"], "timeline_verify");
    assert_eq!(env["expect"], "read");
    assert!(env.get("runId").is_none());
}
