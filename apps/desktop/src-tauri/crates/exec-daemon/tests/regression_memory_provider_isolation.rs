//! Regression test for REV-034: MCP provider project isolation and cross-project denial.

mod support;

use exec_mcp_hub::Provider;
use exec_memory_protocol::{MemoryOp, MemoryResult};
use serde_json::json;
use support::memory_fixture::{make_call, MemoryTestFixture};

#[tokio::test(flavor = "multi_thread")]
async fn test_mcp_project_isolation_retrieve_and_direct_remember() {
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
        ["memory_remember", "memory_retrieve", "memory_overview"]
    );
    let global_id = &fixture.global_id;
    let proj_a_id = &fixture.proj_a_id;
    let proj_b_id = &fixture.proj_b_id;

    // --- 1. SEARCH DENIAL AND ISOLATION ---
    // Session A searches: should see Global + Project A, NEVER Project B
    let outcome = provider.call(make_call(
        "session_a",
        "memory_retrieve",
        json!({ "query": "confidential" }),
    ));
    assert!(outcome.is_ok());
    let search_res = outcome.unwrap().value;
    let items = search_res["items"].as_array().expect("results array");
    let ids: Vec<&str> = items.iter().filter_map(|i| i["id"].as_str()).collect();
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
        "memory_retrieve",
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
        .contains("Unexpected argument 'project_id'"));

    // Session Unbound attempts to search "proj_a": MUST BE DENIED
    let unbound_spoof = provider.call(make_call(
        "session_unbound",
        "memory_retrieve",
        json!({ "query": "confidential", "project_id": "proj_a" }),
    ));
    assert!(unbound_spoof.is_err());
    assert!(unbound_spoof
        .err()
        .unwrap()
        .message
        .contains("Unexpected argument 'project_id'"));

    // --- 2. GET DENIAL AND ISOLATION ---
    // Session A gets its own project memory: OK
    let get_own = provider.call(make_call(
        "session_a",
        "memory_retrieve",
        json!({ "id": proj_a_id }),
    ));
    assert!(get_own.is_ok());
    assert_eq!(get_own.unwrap().value["items"][0]["id"], proj_a_id.as_str());

    // Session A gets global memory: OK
    let get_global = provider.call(make_call(
        "session_a",
        "memory_retrieve",
        json!({ "id": global_id }),
    ));
    assert!(get_global.is_ok());

    // The default active retrieval skips archived notes. Explicit history reads remain available.
    let own = fixture
        .manager
        .query(MemoryOp::GetMemory {
            memory_id: proj_a_id.to_string(),
            project_id: Some(fixture.project_a.clone()),
            checkout: None,
        })
        .await
        .unwrap();
    let MemoryResult::GetMemory(own) = own else {
        panic!("expected detail")
    };
    let archived = fixture
        .manager
        .query(MemoryOp::ArchiveMemory {
            memory_id: proj_a_id.to_string(),
            read_ref: own.memory.read_ref,
            operation_id: Some("fixture-archive-a".into()),
        })
        .await
        .expect("archive through the user-only state operation");
    assert!(matches!(archived, MemoryResult::ArchiveMemory(_)));
    let get_archived = provider.call(make_call(
        "session_a",
        "memory_retrieve",
        json!({ "id": proj_a_id }),
    ));
    assert_eq!(get_archived.unwrap().value["total"], 0);
    let history = provider
        .call(make_call(
            "session_a",
            "memory_retrieve",
            json!({ "id": proj_a_id, "status": "archived" }),
        ))
        .unwrap()
        .value;
    assert_eq!(history["items"][0]["id"], proj_a_id.as_str());

    // Session A attempts to get Project B memory without args: NOT FOUND (denied)
    let get_cross = provider.call(make_call(
        "session_a",
        "memory_retrieve",
        json!({ "id": proj_b_id }),
    ));
    assert_eq!(get_cross.unwrap().value["total"], 0);

    // Session A attempts to get Project B memory with spoofed project_id: DENIED
    let get_spoof = provider.call(make_call(
        "session_a",
        "memory_retrieve",
        json!({ "id": proj_b_id, "project_id": "proj_b" }),
    ));
    assert!(
        get_spoof.is_err(),
        "Cross-project get spoofing must be explicitly denied"
    );
    assert!(get_spoof
        .err()
        .unwrap()
        .message
        .contains("Unexpected argument 'project_id'"));

    // Session Unbound attempts to get Project A memory: NOT FOUND / DENIED
    let get_unbound = provider.call(make_call(
        "session_unbound",
        "memory_retrieve",
        json!({ "id": proj_a_id }),
    ));
    assert_eq!(get_unbound.unwrap().value["total"], 0);

    // --- 3. DIRECT WRITE DENIAL AND ISOLATION ---
    // Session A saves a project memory directly, bound strictly to proj_a.
    let remember_ok = provider.call(make_call(
        "session_a",
        "memory_remember",
        json!({ "title": "New Fact", "lines": ["Fact body"], "scope": "project" }),
    ));
    assert!(remember_ok.is_ok());
    let remembered = remember_ok.unwrap().value;
    assert_eq!(remembered["outcome"], "saved");
    assert_eq!(remembered["scope"], "project");
    assert!(remembered["path"]
        .as_str()
        .unwrap()
        .starts_with(&fixture.root_a));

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
    assert_eq!(
        remember_unbound.unwrap().value["refused_reason"],
        "no_project"
    );

    // Session A ends: its binding must be cleaned up
    provider.session_ended("session_a");
    let remember_ended = provider.call(make_call(
        "session_a",
        "memory_remember",
        json!({ "title": "Late Fact", "lines": ["Body"], "scope": "project" }),
    ));
    assert_eq!(
        remember_ended.unwrap().value["refused_reason"],
        "no_project"
    );

    // Clean up
    fixture.shutdown_signal.trigger();
}
