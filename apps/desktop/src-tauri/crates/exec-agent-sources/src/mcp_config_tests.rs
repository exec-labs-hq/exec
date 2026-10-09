use super::*;
use tempfile::tempdir;

#[test]
fn test_antigravity_least_privilege_config() {
    let tmp = tempdir().unwrap();
    let agy_dir = tmp.path().join(".gemini").join("antigravity-cli");
    fs::create_dir_all(&agy_dir).unwrap();

    let res = configure_antigravity_memory_tools(tmp.path()).unwrap();
    assert!(matches!(res, SourceMcpConfigResult::Configured { .. }));

    // Check settings.json content
    let content = fs::read_to_string(agy_dir.join("settings.json")).unwrap();
    let val: Value = serde_json::from_str(&content).unwrap();
    let allow = val["permissions"]["allow"].as_array().unwrap();

    for tool in MEMORY_TOOLS {
        let perm = format!("mcp(exec/{tool})");
        assert!(
            allow.iter().any(|v| v.as_str() == Some(&perm)),
            "Missing perm: {perm}"
        );
    }
    // Verify no unrestricted mcp(*) exists
    assert!(!allow.iter().any(|v| v.as_str() == Some("mcp(*)")));

    // Idempotent second call
    let res2 = configure_antigravity_memory_tools(tmp.path()).unwrap();
    assert!(matches!(res2, SourceMcpConfigResult::Configured { .. }));
}

#[test]
fn antigravity_status_reflects_existing_permissions_without_writing() {
    let tmp = tempdir().unwrap();
    assert_eq!(
        antigravity_memory_tools_status(tmp.path()),
        SourceMcpToolsStatus::AgentNotInitialized
    );
    let agy_dir = tmp.path().join(".gemini").join("antigravity-cli");
    fs::create_dir_all(&agy_dir).unwrap();
    assert_eq!(
        antigravity_memory_tools_status(tmp.path()),
        SourceMcpToolsStatus::NotConfigured
    );
    assert!(
        !agy_dir.join("settings.json").exists(),
        "probe must not write"
    );

    let partial = json!({ "permissions": { "allow": [
        "mcp(exec/memory_retrieve)", "command(*)"
    ] } });
    fs::write(agy_dir.join("settings.json"), partial.to_string()).unwrap();
    assert_eq!(
        antigravity_memory_tools_status(tmp.path()),
        SourceMcpToolsStatus::Partial {
            missing_tools: vec!["memory_overview".into(), "memory_remember".into()]
        }
    );

    configure_antigravity_memory_tools(tmp.path()).unwrap();
    assert_eq!(
        antigravity_memory_tools_status(tmp.path()),
        SourceMcpToolsStatus::Configured
    );
}

#[test]
fn droid_status_reflects_existing_permissions() {
    let tmp = tempdir().unwrap();
    assert_eq!(
        droid_memory_tools_status(tmp.path()),
        SourceMcpToolsStatus::AgentNotInitialized
    );
    fs::create_dir_all(tmp.path().join(".factory")).unwrap();
    assert_eq!(
        droid_memory_tools_status(tmp.path()),
        SourceMcpToolsStatus::NotConfigured
    );
    configure_droid_memory_tools(tmp.path()).unwrap();
    assert_eq!(
        droid_memory_tools_status(tmp.path()),
        SourceMcpToolsStatus::Configured
    );
}

#[test]
fn test_droid_least_privilege_config() {
    let tmp = tempdir().unwrap();
    let factory_dir = tmp.path().join(".factory");
    fs::create_dir_all(&factory_dir).unwrap();

    let res = configure_droid_memory_tools(tmp.path()).unwrap();
    assert!(matches!(res, SourceMcpConfigResult::Configured { .. }));

    // Check mcp.json content
    let content = fs::read_to_string(factory_dir.join("mcp.json")).unwrap();
    let val: Value = serde_json::from_str(&content).unwrap();
    let exec_tools = &val["persistentPermissions"]["tools"]["exec"];

    for tool in MEMORY_TOOLS {
        assert!(
            exec_tools.get(*tool).is_some(),
            "Missing tool permission: {tool}"
        );
        assert_eq!(exec_tools[*tool]["impactLevel"], "low");
    }

    // Idempotent second call
    let res2 = configure_droid_memory_tools(tmp.path()).unwrap();
    assert!(matches!(res2, SourceMcpConfigResult::Configured { .. }));
}
