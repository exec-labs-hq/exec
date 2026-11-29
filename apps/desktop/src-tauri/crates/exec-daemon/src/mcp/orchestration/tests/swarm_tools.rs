//! Starting agents and seeing what can be started.

use serde_json::{json, Value};

use super::support::{code_of, fixture, Fixture};

fn delegate(f: &Fixture, items: Value) -> Result<Value, exec_mcp_protocol::tool::ToolError> {
    f.root("orchestration_delegate", json!({ "items": items }))
}

#[test]
fn delegating_returns_a_receipt_per_item_and_totals_in_the_documented_shape() {
    let f = fixture();
    let reply = delegate(
        &f,
        json!([
            { "name": "scan", "role": "investigator", "task": "Map the API." },
            { "name": "probe", "spec": { "instructions": "Check it.", "agent": "codex" }, "task": "Probe it.", "title": "Probe" },
            { "name": "verify", "role": "reviewer", "task": "Review.", "dependsOn": ["scan"] }
        ]),
    )
    .unwrap();

    let receipts = reply["receipts"].as_array().unwrap();
    assert_eq!(receipts.len(), 3);
    let scan = &receipts[0];
    assert_eq!(
        (
            scan["name"].as_str(),
            scan["path"].as_str(),
            scan["state"].as_str()
        ),
        (Some("scan"), Some("/root/scan"), Some("starting"))
    );
    assert_eq!(
        (
            scan["mode"].as_str(),
            scan["isolation"].as_str(),
            scan["roleSource"].as_str()
        ),
        (Some("managed"), Some("shared"), Some("builtin"))
    );
    assert!(
        scan.get("worktreeId").is_none() && scan.get("reasonCode").is_none(),
        "absent facts are left out"
    );
    assert_eq!(receipts[1]["roleSource"], "adhoc");
    assert_eq!(
        (
            receipts[2]["state"].as_str(),
            receipts[2]["waitingOn"].as_str()
        ),
        (Some("blocked"), Some("/root/scan"))
    );
    assert_eq!(
        reply["totals"],
        json!({ "accepted": 3, "running": 2, "queued": 0, "blocked": 1, "runBudgetLeft": 97 })
    );
    assert!(reply.get("leaseReleased").is_none());

    let repeat = delegate(
        &f,
        json!([{ "name": "scan", "role": "investigator", "task": "Map the API." }]),
    )
    .unwrap();
    assert_eq!(
        repeat["receipts"][0]["workerId"], scan["workerId"],
        "an exact repeat is the same worker"
    );
}

#[test]
fn a_bad_item_is_named_by_its_place_and_nothing_is_started() {
    let f = fixture();
    let field = |items: Value| {
        let error = delegate(&f, items).unwrap_err();
        assert_eq!(code_of(&error), "invalid_arguments");
        error.details.unwrap()["field"]
            .as_str()
            .unwrap()
            .to_string()
    };
    assert_eq!(field(json!([{ "role": "reviewer" }])), "items[0].task");
    assert_eq!(
        field(json!([{ "role": "reviewer", "task": "x" }, { "task": "y", "wat": 1 }])),
        "items[1].wat"
    );
    assert_eq!(
        field(json!([{ "role": "reviewer", "task": "x", "isolation": "moon" }])),
        "items[0].isolation"
    );
    assert_eq!(
        field(json!([{ "role": "reviewer", "task": "x", "dependsOn": "a" }])),
        "items[0].dependsOn"
    );
    assert_eq!(
        field(json!([{ "role": "reviewer", "task": "x", "spec": "text" }])),
        "items[0].spec"
    );
    assert_eq!(field(json!("items")), "items");
    assert_eq!(field(json!([])), "items");
    let unknown = delegate(&f, json!([{ "role": "wizard", "task": "x" }])).unwrap_err();
    assert_eq!(code_of(&unknown), "unknown_role");
    assert!(unknown.details.unwrap()["valid"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v == "planner"));
    let count: i64 = f
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM orchestration_workers WHERE path LIKE '/root/%/%' OR name = 'x'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn the_catalog_reports_roles_agents_capacity_and_the_adhoc_rules() {
    let f = fixture();
    let catalog = f.root("orchestration_catalog", json!({})).unwrap();
    assert_eq!(catalog["roles"][0]["name"], "Planner");
    assert_eq!(
        catalog["roles"][0]["agents"][0],
        json!({ "agentId": "antigravity_cli", "mode": "managed", "tier": "tools", "ready": true })
    );
    let capacity = &catalog["capacity"];
    assert_eq!(
        (
            capacity["depthRemaining"].as_i64(),
            capacity["maxRsiWorktrees"].as_i64()
        ),
        (Some(4), Some(4))
    );
    assert_eq!(
        (
            capacity["rsiSwarmEnabled"].as_bool(),
            capacity["canSpawnWorktree"].as_bool()
        ),
        (Some(true), Some(true))
    );
    assert_eq!(catalog["adhoc"]["maxInstructionChars"], 4000);
    assert_eq!(catalog["adhoc"]["childMutationCeiling"], "mutating");
}
