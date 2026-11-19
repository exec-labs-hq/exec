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

#[test]
fn native_pi_resolves_bundled_extension_in_dist_only_core_root_with_and_without_bundled_node() {
    let core = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let bundled = core
        .path()
        .join("dist/harness-host/packs/pi/mcp/extension.js");
    std::fs::create_dir_all(bundled.parent().unwrap()).unwrap();
    std::fs::write(&bundled, "export default function () {}\n").unwrap();
    assert!(!core.path().join("src").exists());

    for has_bundled_node in [false, true] {
        let configured = configure_with_runtime(
            launch(),
            "pi",
            workspace.path(),
            Path::new("/Exec/exec-mcp"),
            || Ok(core.path().to_path_buf()),
            has_bundled_node,
        )
        .unwrap();
        let PtyLaunch::Agent {
            args, extra_env, ..
        } = configured
        else {
            panic!("agent");
        };
        assert_eq!(
            &args[..],
            [
                "resume",
                "session-id",
                "--extension",
                bundled.to_str().unwrap()
            ]
        );
        assert!(extra_env
            .iter()
            .any(|(k, v)| k == "EXEC_PI_NATIVE_MCP" && v == "1"));
        assert!(extra_env
            .iter()
            .any(|(k, v)| k == "EXEC_MCP_COMMAND" && v == "/Exec/exec-mcp"));
        assert!(extra_env
            .iter()
            .any(|(k, v)| k == "EXEC_WORKSPACE_PATH" && v == workspace.path().to_str().unwrap()));
    }
}

#[test]
fn native_pi_bundled_node_never_masks_missing_bundle_with_source_tree_and_dev_falls_back() {
    let core = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let source = core
        .path()
        .join("src/harness-host/packs/pi/mcp/extension.ts");
    std::fs::create_dir_all(source.parent().unwrap()).unwrap();
    std::fs::write(&source, "export default function () {}\n").unwrap();

    assert!(configure_with_runtime(
        launch(),
        "pi",
        workspace.path(),
        Path::new("/Exec/exec-mcp"),
        || Ok(core.path().to_path_buf()),
        true,
    )
    .is_err());

    let dev_configured = configure_with_runtime(
        launch(),
        "pi",
        workspace.path(),
        Path::new("/Exec/exec-mcp"),
        || Ok(core.path().to_path_buf()),
        false,
    )
    .unwrap();
    let PtyLaunch::Agent { args, .. } = dev_configured else {
        panic!("agent");
    };
    assert_eq!(
        &args[..],
        [
            "resume",
            "session-id",
            "--extension",
            source.to_str().unwrap()
        ]
    );

    let bundled = core
        .path()
        .join("dist/harness-host/packs/pi/mcp/extension.js");
    std::fs::create_dir_all(bundled.parent().unwrap()).unwrap();
    std::fs::write(&bundled, "export default function () {}\n").unwrap();

    let packaged = configure_with_runtime(
        launch(),
        "pi",
        workspace.path(),
        Path::new("/Exec/exec-mcp"),
        || Ok(core.path().to_path_buf()),
        true,
    )
    .unwrap();
    let PtyLaunch::Agent { args: pkg_args, .. } = packaged else {
        panic!("agent");
    };
    assert_eq!(
        &pkg_args[..],
        [
            "resume",
            "session-id",
            "--extension",
            bundled.to_str().unwrap()
        ]
    );

    let dev_both = configure_with_runtime(
        launch(),
        "pi",
        workspace.path(),
        Path::new("/Exec/exec-mcp"),
        || Ok(core.path().to_path_buf()),
        false,
    )
    .unwrap();
    let PtyLaunch::Agent { args: dev_args, .. } = dev_both else {
        panic!("agent");
    };
    assert_eq!(
        &dev_args[..],
        [
            "resume",
            "session-id",
            "--extension",
            source.to_str().unwrap()
        ]
    );
}
