use super::*;
fn launch() -> PtyLaunch {
    PtyLaunch::agent(
        "/vendor/bin/agent".into(),
        vec!["resume".into(), "session-id".into()],
    )
}
#[test]
fn native_codex_descriptor_is_session_only_and_keeps_resume_arguments() {
    let launch = configure(
        launch(),
        "codex",
        Path::new("/checkout"),
        Path::new("/Exec App/exec-mcp"),
    )
    .unwrap();
    let PtyLaunch::Agent {
        args, extra_env, ..
    } = launch
    else {
        panic!("agent")
    };
    assert_eq!(&args[args.len() - 2..], ["resume", "session-id"]);
    assert!(args
        .iter()
        .any(|arg| arg.starts_with("mcp_servers.exec-native-")
            && arg.ends_with(".command=\"/Exec App/exec-mcp\"")));
    assert!(args
        .iter()
        .any(|arg| arg.ends_with(".env_vars=[\"EXEC_MCP_SOCKET\"]")));
    assert!(!args.join(" ").contains("EXEC_MCP_TOKEN"));
    assert!(!extra_env.iter().any(|(key, _)| key == "EXEC_MCP_TOKEN"));
}
#[test]
fn native_claude_descriptor_is_an_ephemeral_stdio_overlay_without_a_secret() {
    let launch = configure(
        launch(),
        "claude_code",
        Path::new("/checkout"),
        Path::new("/Exec App/exec-mcp"),
    )
    .unwrap();
    let PtyLaunch::Agent { args, .. } = launch else {
        panic!("agent")
    };
    assert_eq!(args[0], "--mcp-config");
    let config: serde_json::Value = serde_json::from_str(&args[1]).unwrap();
    let servers = config["mcpServers"].as_object().unwrap();
    assert_eq!(servers.len(), 1);
    assert!(servers.keys().next().unwrap().starts_with("exec-native-"));
    let server = servers.values().next().unwrap();
    assert_eq!(server["command"], "/Exec App/exec-mcp");
    assert_eq!(server["type"], "stdio");
    assert!(server["env"].get("EXEC_MCP_TOKEN").is_none());
    assert_eq!(&args[2..], ["resume", "session-id"]);
}

#[test]
fn native_droid_invalid_project_config_prevents_false_ready_launch() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join(".factory")).unwrap();
    let config = root.path().join(".factory/mcp.json");
    std::fs::write(&config, "not valid JSON").unwrap();
    assert!(configure(launch(), "droid", root.path(), Path::new("/Exec/exec-mcp")).is_err());
    assert_eq!(std::fs::read_to_string(config).unwrap(), "not valid JSON");
}

#[test]
fn native_opencode_does_not_replace_any_vendor_configuration_environment() {
    let root = tempfile::tempdir().unwrap();
    let configured = configure(
        launch(),
        "opencode",
        root.path(),
        Path::new("/Exec/exec-mcp"),
    )
    .unwrap();
    let PtyLaunch::Agent { extra_env, .. } = configured else {
        panic!("agent");
    };
    assert!(!extra_env.iter().any(|(key, _)| matches!(
        key.as_str(),
        "OPENCODE_CONFIG_CONTENT" | "OPENCODE_CONFIG" | "OPENCODE_CONFIG_DIR"
    )));
    assert!(root.path().join(".opencode/opencode.json").is_file());
}

#[test]
fn unqualified_native_provider_cannot_be_reported_as_tools_ready() {
    assert!(configure(
        launch(),
        "future_vendor",
        Path::new("/checkout"),
        Path::new("/Exec/exec-mcp")
    )
    .is_err());
}
#[test]
fn grok_native_resume_selects_the_qualified_in_process_owner() {
    let root = tempfile::tempdir().unwrap();
    let configured = configure(
        launch(),
        "grok_build",
        root.path(),
        Path::new("/Exec/exec-mcp"),
    )
    .unwrap();
    let PtyLaunch::Agent { args, .. } = configured else {
        panic!("agent");
    };
    assert_eq!(&args[..], ["--no-leader", "resume", "session-id"]);
    assert!(root.path().join(".grok/config.toml").is_file());
}
