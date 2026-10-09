//! Published calls teach checkout binding without relaxing authorization.
mod support;
use exec_mcp_hub::Provider;
use exec_mcp_protocol::tool::ErrorCode;
use serde_json::json;
use support::memory_fixture::{make_call, MemoryTestFixture};

#[tokio::test(flavor = "multi_thread")]
async fn descriptors_teach_bound_calls_and_prefer_checked_retrieval() {
    let f = MemoryTestFixture::setup().await;
    for tool in f.provider.catalog() {
        if matches!(tool.name.as_str(), "memory_retrieve" | "memory_overview") {
            assert!(
                tool.description.contains("omit project and project_id"),
                "{}",
                tool.name
            );
            assert!(tool.description.contains("scope"));
            let project = tool.input_schema["properties"]["project"]["description"]
                .as_str()
                .unwrap_or_default();
            assert!(project.contains("unbound"));
            assert!(project.contains("omit"));
            assert!(project.contains("project_id"));
            let scope = tool.input_schema["properties"]["scope"]["description"]
                .as_str()
                .unwrap_or_default();
            assert!(scope.contains("own checkout"));
            assert!(tool.input_schema["properties"].get("project_id").is_none());
            assert_eq!(tool.input_schema["additionalProperties"], false);
        }
    }
    f.shutdown_signal.trigger();
}

#[tokio::test(flavor = "multi_thread")]
async fn bound_override_errors_teach_a_safe_retry_without_disclosing_another_checkout() {
    let f = MemoryTestFixture::setup().await;
    for (tool, args) in [
        (
            "memory_overview",
            json!({"scope":"all","project":f.project_a}),
        ),
        (
            "memory_retrieve",
            json!({"scope":"all","project":f.project_b}),
        ),
    ] {
        let error = f
            .provider
            .call(make_call("session_a", tool, args))
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidArguments);
        assert!(
            error.message.contains("omit project and project_id"),
            "{tool}: {}",
            error.message
        );
        assert!(error.message.contains("memory_retrieve"));
        assert!(!error.message.contains(&f.project_b));
        assert!(!error.message.contains(&f.root_b));
    }
    // The suggested calls use the host binding, returning personal plus this checkout only.
    let overview = f
        .provider
        .call(make_call(
            "session_a",
            "memory_overview",
            json!({"scope":"all"}),
        ))
        .unwrap()
        .value;
    assert_eq!(overview["project_id"], f.project_a);
    assert_eq!(overview["counts"]["personal"]["active"], 1);
    assert_eq!(overview["counts"]["project"]["active"], 1);
    let page = f
        .provider
        .call(make_call(
            "session_a",
            "memory_retrieve",
            json!({"scope":"all"}),
        ))
        .unwrap()
        .value;
    let ids: Vec<_> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|item| item["id"].as_str())
        .collect();
    assert!(ids.contains(&f.global_id.as_str()));
    assert!(ids.contains(&f.proj_a_id.as_str()));
    assert!(!ids.contains(&f.proj_b_id.as_str()));
    f.shutdown_signal.trigger();
}

#[tokio::test(flavor = "multi_thread")]
async fn unbound_reads_resolve_registered_project_names_without_bypassing_note_checks() {
    let f = MemoryTestFixture::setup().await;
    let page = f
        .provider
        .call(make_call(
            "session_unbound",
            "memory_retrieve",
            json!({"query":"confidential", "project":"proj_a", "scope":"project", "detail":"full"}),
        ))
        .unwrap()
        .value;
    let items = page["items"].as_array().unwrap();
    assert!(items.iter().any(|item| item["id"] == f.proj_a_id));
    assert!(!items.iter().any(|item| item["id"] == f.proj_b_id));
    assert!(items.iter().all(|item| item["read_token"].is_string()));
    assert!(items
        .iter()
        .all(|item| item["path"].as_str().unwrap().starts_with(&f.root_a)));
    f.shutdown_signal.trigger();
}
