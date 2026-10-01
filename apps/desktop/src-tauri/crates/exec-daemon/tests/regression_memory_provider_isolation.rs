//! Regression test for REV-034: MCP provider project isolation and cross-project denial.

mod support;

use exec_mcp_hub::Provider;
use exec_memory_protocol::{MemoryOp, MemoryResult};
use serde_json::json;
use support::memory_fixture::{make_call, MemoryTestFixture};

#[tokio::test(flavor = "multi_thread")]
async fn test_mcp_project_isolation_search_get_and_direct_remember() {
    let fixture = MemoryTestFixture::setup().await;
    let provider = &fixture.provider;
    let hub = exec_mcp_hub::Hub::new();
    hub.registry()
        .register(provider.clone())
        .expect("memory provider registers");
    assert!(hub.registry().has_provider("memory"));
    let names: Vec<_> = provider
        .catalog()
        .into_iter()
        .map(|tool| tool.name)
        .collect();
    assert_eq!(
        names,
        [
            "memory_search",
            "memory_get",
            "memory_remember",
            "memory_feedback",
            "trajectory_outcome"
        ]
    );
    let global_id = &fixture.global_id;
    let proj_a_id = &fixture.proj_a_id;
    let proj_b_id = &fixture.proj_b_id;

    // --- 1. SEARCH DENIAL AND ISOLATION ---
    // Session A searches: should see Global + Project A, NEVER Project B
    let outcome = provider.call(make_call(
        "session_a",
        "memory_search",
        json!({ "query": "confidential" }),
    ));
    assert!(outcome.is_ok());
    let search_res = outcome.unwrap().value;
    let items = search_res["results"].as_array().expect("results array");
    let ids: Vec<&str> = items
        .iter()
        .filter_map(|i| i["memory_id"].as_str())
        .collect();
    assert!(
        ids.contains(&proj_a_id.as_str()),
        "Session A must see Project A memory"
    );
    assert!(
        !ids.contains(&proj_b_id.as_str()),
        "Session A must NEVER see Project B memory"
    );

    // Session A attempts to override project_id to "proj_b": MUST BE DENIED
    let spoof_search = provider.call(make_call(
        "session_a",
        "memory_search",
        json!({ "query": "confidential", "project_id": "proj_b" }),
    ));
    assert!(
        spoof_search.is_err(),
        "Cross-project search spoofing must be denied"
    );
    assert!(spoof_search
        .err()
        .unwrap()
        .message
        .contains("Cross-project memory search denied"));

    // Session Unbound attempts to search "proj_a": MUST BE DENIED
    let unbound_spoof = provider.call(make_call(
        "session_unbound",
        "memory_search",
        json!({ "query": "confidential", "project_id": "proj_a" }),
    ));
    assert!(unbound_spoof.is_err());
    assert!(unbound_spoof
        .err()
        .unwrap()
        .message
        .contains("Cross-project memory search denied"));

    // --- 2. GET DENIAL AND ISOLATION ---
    // Session A gets its own project memory: OK
    let get_own = provider.call(make_call(
        "session_a",
        "memory_get",
        json!({ "memory_id": proj_a_id }),
    ));
    assert!(get_own.is_ok());
    assert_eq!(get_own.unwrap().value["memory"]["id"], proj_a_id.as_str());

    // Session A gets global memory: OK
    let get_global = provider.call(make_call(
        "session_a",
        "memory_get",
        json!({ "memory_id": global_id }),
    ));
    assert!(get_global.is_ok());

    // A person can archive through the Console path, but an agent can no longer
    // retrieve that record even when it remains visible to Console history.
    let archived = fixture
        .manager
        .query(MemoryOp::ArchiveMemory {
            memory_id: proj_a_id.to_string(),
        })
        .await
        .expect("archive through the user-only state operation");
    assert!(matches!(archived, MemoryResult::ArchiveMemory(_)));
    let get_archived = provider.call(make_call(
        "session_a",
        "memory_get",
        json!({ "memory_id": proj_a_id }),
    ));
    assert!(
        get_archived.is_err(),
        "Archived memory must be hidden from agents"
    );

    // Session A attempts to get Project B memory without args: NOT FOUND (denied)
    let get_cross = provider.call(make_call(
        "session_a",
        "memory_get",
        json!({ "memory_id": proj_b_id }),
    ));
    assert!(
        get_cross.is_err(),
        "Access to Project B memory from Session A must fail"
    );

    // Session A attempts to get Project B memory with spoofed project_id: DENIED
    let get_spoof = provider.call(make_call(
        "session_a",
        "memory_get",
        json!({ "memory_id": proj_b_id, "project_id": "proj_b" }),
    ));
    assert!(
        get_spoof.is_err(),
        "Cross-project get spoofing must be explicitly denied"
    );
    assert!(get_spoof
        .err()
        .unwrap()
        .message
        .contains("Cross-project memory access denied"));

    // Session Unbound attempts to get Project A memory: NOT FOUND / DENIED
    let get_unbound = provider.call(make_call(
        "session_unbound",
        "memory_get",
        json!({ "memory_id": proj_a_id }),
    ));
    assert!(
        get_unbound.is_err(),
        "Unbound session must not access project memory"
    );

    // --- 3. DIRECT WRITE DENIAL AND ISOLATION ---
    // Session A saves a project memory directly, bound strictly to proj_a.
    let remember_ok = provider.call(make_call(
        "session_a",
        "memory_remember",
        json!({ "title": "New Fact", "lines": ["Fact body"], "scope": "project" }),
    ));
    assert!(remember_ok.is_ok());
    let remembered = remember_ok.unwrap().value;
    assert_eq!(remembered["outcome"], "created");
    assert_eq!(remembered["memory"]["scope_id"], "proj_a");
    assert_eq!(remembered["memory"]["created_by"]["kind"], "agent");
    assert_eq!(remembered["memory"]["created_by"]["harness_id"], "codex");

    // Session A attempts to override its project: MUST BE DENIED.
    let remember_spoof = provider.call(make_call(
        "session_a",
        "memory_remember",
        json!({ "title": "Injected Fact", "lines": ["Body"], "scope": "project", "scope_id": "proj_b" }),
    ));
    assert!(
        remember_spoof.is_err(),
        "Cross-project direct write must be denied"
    );
    assert!(remember_spoof
        .err()
        .unwrap()
        .message
        .contains("bound to the current session"));

    // Session Unbound attempts to save a project memory: MUST BE DENIED.
    let remember_unbound = provider.call(make_call(
        "session_unbound",
        "memory_remember",
        json!({ "title": "Orphan Fact", "lines": ["Body"], "scope": "project" }),
    ));
    assert!(
        remember_unbound.is_err(),
        "Unbound session cannot save project memory"
    );
    assert!(remember_unbound
        .err()
        .unwrap()
        .message
        .contains("without a bound project"));

    // Session A ends: its binding must be cleaned up
    provider.session_ended("session_a");
    let remember_ended = provider.call(make_call(
        "session_a",
        "memory_remember",
        json!({ "title": "Late Fact", "lines": ["Body"], "scope": "project" }),
    ));
    assert!(
        remember_ended.is_err(),
        "Ended session must have project binding removed"
    );

    // Clean up
    fixture.shutdown_signal.trigger();
}
