//! Agent memory has one discovery tool, one retrieval tool and one write tool.
use exec_daemon::memory::{MemoryManager, MemoryProvider};
use exec_mcp_hub::{Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::ErrorCode;
use serde_json::json;
use std::time::{Duration, Instant};

#[tokio::test]
async fn memory_catalog_contains_exactly_the_three_supported_tools() {
    let temp = tempfile::tempdir().unwrap();
    let provider = MemoryProvider::new(
        MemoryManager::new(temp.path()),
        tokio::runtime::Handle::current(),
        None,
    );
    let mut names: Vec<_> = provider
        .catalog()
        .into_iter()
        .map(|tool| tool.name)
        .collect();
    names.sort();
    assert_eq!(
        names,
        ["memory_overview", "memory_remember", "memory_retrieve"]
    );
}

#[tokio::test]
async fn retired_memory_tools_are_unknown_without_running_a_handler() {
    let temp = tempfile::tempdir().unwrap();
    let provider = MemoryProvider::new(
        MemoryManager::new(temp.path()),
        tokio::runtime::Handle::current(),
        None,
    );
    for tool in [
        "memory_search",
        "memory_get",
        "memory_feedback",
        "trajectory_outcome",
    ] {
        let error = provider
            .call(ToolCall {
                call_id: "retired-tool-probe".into(),
                session: "unbound-probe".into(),
                tool: tool.into(),
                principal: Principal::LocalUser,
                arguments: json!({}),
                deadline: Instant::now() + Duration::from_secs(1),
            })
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::NotFound, "{tool}");
        assert_eq!(error.message, format!("Unknown tool: {tool}"));
    }
    assert!(!temp.path().join("query.sock").exists());
}
