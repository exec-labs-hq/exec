//! Owning pure tests for the host envelope and output shaping. No AppHandle, host, network or user data.
//! Envelope fields are checked against the root host stage's strict schemas (host/src/protocol.ts):
//! tool.call {projectId,tool,args,actor,runId?,pageId?}; tool.batch {projectId,calls,actor,runId?,pageId?};
//! screenshot {projectId,nodeId?,pageId?,maxSide}; export.code {projectId,nodeId?,nodeIds?,format}.
use std::path::PathBuf;

use serde_json::{json, Map, Value};

use super::{envelope, shape};
use crate::studio::mcp::identity::{host_actor, Authority};
use crate::studio::mcp::route::route;

fn authority(run: Option<&str>) -> Authority {
    Authority {
        thread_id: "thread-1".into(),
        worktree: PathBuf::from("/tmp/wt"),
        roots: vec!["/tmp/wt".into()],
        actor: run.map_or("agent:mcp:session-4".to_owned(), |run| {
            format!("agent:{run}")
        }),
        run_id: run.map(str::to_owned),
        account_epoch: 1,
        expires_at_ms: None,
    }
}
fn args(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

#[test]
fn a_mutating_tool_call_carries_actor_run_and_page_but_no_identity_fields() {
    let plan = route("canvas_update", &args(json!({"canvas": "cp_1", "run_id": "run-1", "page": "0:1", "updates": [{"id": "1:2", "props": {"x": 1}}]}))).unwrap();
    let (operation, value) = envelope(&plan, "cp_1", &authority(Some("run-1")));
    assert_eq!(operation, "tool.call");
    assert_eq!(
        value,
        json!({
            "projectId": "cp_1", "actor": "agent:run-1", "runId": "run-1", "pageId": "0:1",
            "tool": "update_canvas_nodes", "args": {"updates": [{"id": "1:2", "props": {"x": 1}}]},
        })
    );
    assert!(host_actor(value["actor"].as_str().unwrap()));
}

#[test]
fn a_named_door_call_carries_its_door_to_the_host_and_only_the_write_door_claims_a_run() {
    let body = json!({"canvas": "cp_1", "run_id": "run-1", "page": "0:1", "name": "set_blend", "args": {"id": "1:2", "mode": "MULTIPLY"}});
    let apply = route("canvas_apply", &args(body.clone())).unwrap();
    let (operation, value) = envelope(&apply, "cp_1", &authority(Some("run-1")));
    assert_eq!(operation, "tool.call");
    assert_eq!(
        value,
        json!({
            "projectId": "cp_1", "actor": "agent:run-1", "runId": "run-1", "pageId": "0:1",
            "tool": "set_blend", "args": {"id": "1:2", "mode": "MULTIPLY"}, "expect": "write",
        })
    );
    let call = route("canvas_call", &args(body)).unwrap();
    let (_, value) = envelope(&call, "cp_1", &authority(Some("run-1")));
    assert_eq!(value["expect"], "read");
    assert!(
        value.get("runId").is_none(),
        "a read door never claims a run"
    );
}

#[test]
fn reads_never_claim_a_run_and_unscoped_calls_use_the_mcp_actor() {
    let plan = route("canvas_read", &args(json!({"canvas": "cp_1", "depth": 2}))).unwrap();
    let (operation, value) = envelope(&plan, "cp_1", &authority(Some("run-1")));
    assert_eq!(operation, "tool.call");
    assert!(value.get("runId").is_none() && value.get("pageId").is_none());
    let write = route(
        "canvas_create_frame",
        &args(json!({"canvas": "cp_1", "name": "Hero", "preset": "desktop-1440"})),
    )
    .unwrap();
    let (_, value) = envelope(&write, "cp_1", &authority(None));
    assert_eq!(value["actor"], "agent:mcp:session-4");
    assert!(value.get("runId").is_none());
}

#[test]
fn selection_reaches_the_host_as_its_own_operation_with_only_canvas() {
    let selection = route("canvas_selection", &args(json!({"canvas": "c"}))).unwrap();
    assert_eq!(
        envelope(&selection, "cp_1", &authority(None)),
        ("selection.read", json!({"projectId": "cp_1"}))
    );
}

#[test]
fn layout_is_one_batch_and_host_operations_carry_only_their_own_fields() {
    let layout = route("canvas_set_layout", &args(json!({"canvas": "c", "id": "1:2", "run_id": "run-1", "layout": {"spacing": 8}, "child": {"grow": 1}}))).unwrap();
    let (operation, value) = envelope(&layout, "cp_1", &authority(Some("run-1")));
    assert_eq!(operation, "tool.batch");
    assert_eq!(
        value["calls"],
        json!([
            {"tool": "set_layout", "args": {"spacing": 8, "id": "1:2"}},
            {"tool": "set_layout_child", "args": {"grow": 1, "id": "1:2"}},
        ])
    );
    assert_eq!(value["runId"], "run-1");
    let shot = route(
        "canvas_screenshot",
        &args(json!({"canvas": "c", "id": "1:2", "page": "0:1", "max_side": 512})),
    )
    .unwrap();
    let (operation, value) = envelope(&shot, "cp_1", &authority(None));
    assert_eq!(
        (operation, value),
        (
            "screenshot",
            json!({"projectId": "cp_1", "nodeId": "1:2", "pageId": "0:1", "maxSide": 512})
        )
    );
    let code = route(
        "canvas_export_code",
        &args(json!({"canvas": "c", "id": "1:2", "format": "tailwind"})),
    )
    .unwrap();
    let (operation, value) = envelope(&code, "cp_1", &authority(None));
    assert_eq!(
        (operation, value),
        (
            "export.code",
            json!({"projectId": "cp_1", "nodeId": "1:2", "format": "tailwind", "assets": "files"})
        )
    );
}

#[test]
fn export_code_returns_the_code_with_the_files_it_references_and_nothing_else() {
    let plan = route(
        "canvas_export_code",
        &args(json!({"canvas": "c", "id": "1:2", "format": "tailwind"})),
    )
    .unwrap();
    let host = json!({"code": "<img />", "assets": ["media/2f/2f.png"], "secret": 1});
    assert_eq!(
        shape(&plan, host).unwrap().value,
        json!({"code": "<img />", "assets": ["media/2f/2f.png"]})
    );
    for malformed in [json!({"code": "x"}), json!({"code": "x", "assets": [1]})] {
        assert_eq!(shape(&plan, malformed).err().unwrap().code, "unavailable");
    }
}

#[test]
fn get_jsx_truncation_flags_and_total_length_are_preserved_exactly() {
    let plan = route("canvas_get_jsx", &args(json!({"canvas": "c", "id": "1:2"}))).unwrap();
    let truncated = json!({"id": "1:2", "name": "Hero", "jsx": "x".repeat(12_000), "truncated": true, "totalLength": 30_000});
    let shaped = shape(&plan, truncated.clone()).unwrap();
    assert_eq!(shaped.value, truncated);
    assert_eq!(shaped.value["truncated"], true);
    assert_eq!(shaped.value["totalLength"], 30_000);
    assert!(shaped.image.is_none());
}

#[test]
fn screenshots_are_bounded_and_variable_lists_combine_exactly() {
    let shot = route("canvas_screenshot", &args(json!({"canvas": "c"}))).unwrap();
    let small = json!({"png": "AAAA", "width": 2, "height": 3});
    let shaped = shape(&shot, small).unwrap();
    assert_eq!(shaped.value, json!({"width": 2, "height": 3}));
    assert_eq!(shaped.image.unwrap().mime_type, "image/png");
    let big = json!({"png": "A".repeat(640 * 1024 + 4), "width": 1, "height": 1});
    assert_eq!(shape(&shot, big).err().unwrap().code, "too_large");
    // 640 KiB of base64 is exactly 480 KiB decoded: the two contracted caps coincide at the boundary.
    let boundary = json!({"png": "A".repeat(640 * 1024), "width": 1, "height": 1});
    assert!(shape(&shot, boundary).is_ok());
    let list = route(
        "canvas_variables",
        &args(json!({"canvas": "c", "action": "list"})),
    )
    .unwrap();
    let combined = shape(&list, json!({"results": [{"count": 1, "variables": [{"id": "v"}]}, {"count": 1, "collections": [{"id": "c"}]}]})).unwrap();
    assert_eq!(
        combined.value,
        json!({"count": 1, "variables": [{"id": "v"}], "collections": [{"id": "c"}]})
    );
    let oversized = route("canvas_describe", &args(json!({"canvas": "c"}))).unwrap();
    assert_eq!(
        shape(&oversized, json!({"text": "x".repeat(257 * 1024)}))
            .err()
            .unwrap()
            .code,
        "too_large"
    );
}
