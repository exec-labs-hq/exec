//! Route validation for reading motion source and version-checked replacement.
use serde_json::{json, Map, Value};

use super::host_call::envelope;
use super::identity::Authority;
use super::route::route;

fn map(value: Value) -> Map<String, Value> {
    value.as_object().expect("json object").clone()
}

fn authority() -> Authority {
    Authority {
        thread_id: "thread-1".into(),
        worktree: "/tmp/wt".into(),
        roots: vec!["/tmp/wt".into()],
        actor: "agent:mcp:session-1".into(),
        run_id: None,
        account_epoch: 1,
        expires_at_ms: None,
    }
}

#[test]
fn timeline_read_forwards_clip_source_only_as_a_pair() {
    let plan = route(
        "video_timeline_read",
        &map(json!({"canvas": "cp_1", "clip": "c_m", "source": true})),
    )
    .expect("clip+source routes");
    let (_, env) = envelope(&plan, "cp_1", &authority());
    assert_eq!(env["args"]["clip"], "c_m");
    assert_eq!(env["args"]["source"], true);
    for bad in [
        json!({"canvas": "cp_1", "clip": "c_m"}),
        json!({"canvas": "cp_1", "source": true}),
        json!({"canvas": "cp_1", "clip": "c_m", "source": "yes"}),
        json!({"canvas": "cp_1", "clip": "", "source": true}),
        json!({"canvas": "cp_1", "clip": "x".repeat(65), "source": true}),
    ] {
        assert!(
            route("video_timeline_read", &map(bad.clone())).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn motion_write_forwards_version_guard_only_for_an_existing_clip() {
    let html = "<template><div id=\"root\"></div></template>";
    let plan = route(
        "video_motion_write",
        &map(json!({"canvas": "cp_1", "clip": "c_m", "html": html, "expected_version": "mv1:abc", "allow_discard": false})),
    )
    .expect("guarded clip write routes");
    let (_, env) = envelope(&plan, "cp_1", &authority());
    assert_eq!(env["args"]["expected_version"], "mv1:abc");
    assert_eq!(env["args"]["allow_discard"], false);
    for bad in [
        json!({"canvas": "cp_1", "place": {"start": 0, "dur": 30}, "html": html, "expected_version": "mv1:abc"}),
        json!({"canvas": "cp_1", "clip": "c_m", "html": html, "allow_discard": "yes"}),
        json!({"canvas": "cp_1", "clip": "c_m", "html": html, "expected_version": ""}),
        json!({"canvas": "cp_1", "clip": "c_m", "html": html, "expected_version": "v".repeat(81)}),
    ] {
        assert!(
            route("video_motion_write", &map(bad.clone())).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn motion_write_to_an_existing_clip_needs_a_token_and_names_the_read_step() {
    let html = "<template><div id=\"root\"></div></template>";
    for args in [
        json!({"canvas": "cp_1", "clip": "c_m", "html": html}),
        json!({"canvas": "cp_1", "clip": "c_m", "html": html, "allow_discard": true}),
        json!({"canvas": "cp_1", "clip": "c_m", "from_block": "title-kinetic", "allow_discard": true}),
    ] {
        let error = route("video_motion_write", &map(args.clone()))
            .err()
            .unwrap_or_else(|| panic!("a token-less write must be refused: {args}"));
        let text = format!("{error:?}");
        assert!(
            text.contains("video_timeline_read with clip and source set to true"),
            "{text}"
        );
    }
    let new_clip = json!({"canvas": "cp_1", "place": {"start": 0, "dur": 30}, "html": html});
    assert!(route("video_motion_write", &map(new_clip)).is_ok());
}

#[test]
fn storyboard_is_readable_and_editable_through_the_timeline_tools() {
    let read = route(
        "video_timeline_read",
        &map(json!({"canvas": "cp_1", "include": ["storyboard", "clips"]})),
    )
    .expect("storyboard include routes");
    let (_, env) = envelope(&read, "cp_1", &authority());
    assert_eq!(env["args"]["include"], json!(["storyboard", "clips"]));

    let edit = route(
        "video_timeline_edit",
        &map(json!({"canvas": "cp_1", "ops": [
            {"op": "storyboard", "edit": {"kind": "add", "beat": "Hook", "plannedDurF": 90}},
            {"op": "storyboard", "edit": {"kind": "approve", "id": "s1", "reviewed": "sr1:abc"}}
        ]})),
    )
    .expect("storyboard ops route");
    assert!(edit.mutating);

    for bad in [
        json!({"canvas": "cp_1", "ops": [{"op": "storyboard", "edit": {"kind": "add", "url": "https://x"}}]}),
        json!({"canvas": "cp_1", "ops": [{"op": "storyboard", "path": "/etc/passwd"}]}),
    ] {
        assert!(
            route("video_timeline_edit", &map(bad.clone())).is_err(),
            "{bad}"
        );
    }
}
