use exec_agent_sources::mcp_config::{
    antigravity_memory_tools_status, configure_antigravity_memory_tools, MEMORY_TOOLS,
};
use exec_memory_protocol::SourceMcpToolsStatus;
use serde_json::{json, Value};
use std::fs;

const RETIRED: &[&str] = &[
    "memory_search",
    "memory_get",
    "memory_feedback",
    "trajectory_outcome",
];

#[test]
fn memory_permissions_expose_only_the_three_note_tools() {
    assert_eq!(
        MEMORY_TOOLS,
        &["memory_retrieve", "memory_overview", "memory_remember"]
    );
}

#[test]
fn retired_grants_offer_an_update_even_when_current_tools_are_configured() {
    let home = tempfile::tempdir().unwrap();
    let antigravity = home.path().join(".gemini/antigravity-cli/settings.json");
    fs::create_dir_all(antigravity.parent().unwrap()).unwrap();
    let all: Vec<_> = MEMORY_TOOLS.iter().chain(RETIRED).copied().collect();
    let allow: Vec<_> = all.iter().map(|tool| format!("mcp(exec/{tool})")).collect();
    fs::write(
        &antigravity,
        json!({"permissions":{"allow":allow}}).to_string(),
    )
    .unwrap();
    let before = fs::read(&antigravity).unwrap();
    assert_eq!(
        antigravity_memory_tools_status(home.path()),
        SourceMcpToolsStatus::Outdated
    );
    assert_eq!(fs::read(&antigravity).unwrap(), before);
    configure_antigravity_memory_tools(home.path()).unwrap();
    assert_eq!(
        antigravity_memory_tools_status(home.path()),
        SourceMcpToolsStatus::Configured
    );
}

#[test]
fn antigravity_reconfiguration_removes_only_retired_exec_grants() {
    let home = tempfile::tempdir().unwrap();
    let directory = home.path().join(".gemini/antigravity-cli");
    fs::create_dir_all(&directory).unwrap();
    let path = directory.join("settings.json");
    let mut allow: Vec<Value> = RETIRED
        .iter()
        .map(|tool| json!(format!("mcp(exec/{tool})")))
        .collect();
    allow.extend([json!("command(read)"), json!("mcp(other/memory_get)")]);
    fs::write(&path, json!({"permissions":{"allow":allow}}).to_string()).unwrap();
    configure_antigravity_memory_tools(home.path()).unwrap();
    let configured: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let allow = configured["permissions"]["allow"].as_array().unwrap();
    assert_eq!(allow.len(), 5);
    assert!(allow.contains(&json!("command(read)")));
    assert!(allow.contains(&json!("mcp(other/memory_get)")));
    for tool in RETIRED {
        assert!(!allow.contains(&json!(format!("mcp(exec/{tool})"))));
    }
    for tool in MEMORY_TOOLS {
        assert!(allow.contains(&json!(format!("mcp(exec/{tool})"))));
    }
    let first = fs::read(&path).unwrap();
    configure_antigravity_memory_tools(home.path()).unwrap();
    assert_eq!(fs::read(&path).unwrap(), first);
}
