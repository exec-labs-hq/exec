use super::{ensure, Cli};
use std::os::unix::fs::PermissionsExt;

#[test]
fn approved_external_registration_is_never_removed_or_overwritten() {
    let temp = tempfile::tempdir().unwrap();
    let log = temp.path().join("calls.jsonl");
    let program = temp.path().join("fake-agent");
    let script=format!("#!/usr/bin/python3\nimport json, sys\nwith open({}, 'a') as log:\n log.write(json.dumps(sys.argv[1:]) + '\\n')\nprint(json.dumps({{'mcpServers': {{'exec': {{'command': '/x/exec-mcp', 'args': ['--connection', 'approved-id']}}}}}}))\n",serde_json::to_string(log.to_str().unwrap()).unwrap());
    std::fs::write(&program, script).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    ensure(
        Cli::Copilot,
        &program,
        std::path::Path::new("/x/exec-mcp"),
        temp.path(),
    );
    let calls = std::fs::read_to_string(log).unwrap();
    assert!(
        !calls.contains("remove") && !calls.contains("add"),
        "existing approved configuration must be preserved: {calls}"
    );
}

#[test]
fn a_project_entry_with_a_legacy_name_requires_review_before_removal() {
    let temp = tempfile::tempdir().unwrap();
    let log = temp.path().join("calls.jsonl");
    let program = temp.path().join("fake-agent");
    let script=format!("#!/usr/bin/python3\nimport sys\nwith open({}, 'a') as log:\n log.write(' '.join(sys.argv[1:]))\n",serde_json::to_string(log.to_str().unwrap()).unwrap());
    std::fs::write(&program, script).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    super::preserve_legacy_from_worktree(Cli::Qwen, &program, temp.path());
    assert!(
        !log.exists(),
        "a server name does not prove Exec owns a project configuration entry"
    );
}

#[test]
fn antigravity_registration_retries_after_settings_dir_is_initialized_and_ignores_ambient_home() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("configured-home");
    let ambient_home = temp.path().join("ambient-home");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(ambient_home.join(".gemini/antigravity-cli")).unwrap();
    std::fs::write(
        ambient_home.join(".gemini/antigravity-cli/settings.json"),
        r#"{"theme":"untouched"}"#,
    )
    .unwrap();

    let log = temp.path().join("agy-calls.jsonl");
    let state = temp.path().join("agy-added");
    let program = temp.path().join("agy");
    let script = format!(
        "#!/usr/bin/python3\nimport json, os, pathlib, sys\nlog = pathlib.Path({log})\nstate = pathlib.Path({state})\nwith log.open('a') as fh:\n    fh.write(json.dumps({{'argv': sys.argv[1:], 'home': os.environ.get('HOME')}}) + '\\n')\nif sys.argv[1:3] == ['mcp', 'list']:\n    if state.exists():\n        print(json.dumps({{'mcpServers': {{'exec': {{'command': '/x/exec-mcp'}}}}}}))\n    else:\n        print(json.dumps({{'mcpServers': {{}}}}))\nelif sys.argv[1:3] == ['mcp', 'add']:\n    state.write_text('added')\n",
        log = serde_json::to_string(log.to_str().unwrap()).unwrap(),
        state = serde_json::to_string(state.to_str().unwrap()).unwrap(),
    );
    std::fs::write(&program, script).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();

    // First launch: `.gemini/antigravity-cli` does not exist yet in `home`.
    ensure(
        Cli::Antigravity,
        &program,
        std::path::Path::new("/x/exec-mcp"),
        &home,
    );
    assert!(state.exists(), "exec MCP entry added on first launch");
    assert!(!home.join(".gemini").exists());

    // Now Antigravity initializes its settings directory under `home`.
    std::fs::create_dir_all(home.join(".gemini/antigravity-cli")).unwrap();
    ensure(
        Cli::Antigravity,
        &program,
        std::path::Path::new("/x/exec-mcp"),
        &home,
    );
    let configured: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(home.join(".gemini/antigravity-cli/settings.json")).unwrap(),
    )
    .unwrap();
    let allow = configured["permissions"]["allow"].as_array().unwrap();
    for tool in super::WORKER_TOOLS {
        assert!(allow.contains(&serde_json::json!(format!("mcp(exec/{tool})"))));
    }
    assert_eq!(
        std::fs::read_to_string(ambient_home.join(".gemini/antigravity-cli/settings.json"))
            .unwrap(),
        r#"{"theme":"untouched"}"#
    );

    // Third launch is cached by (home_root, cli) and spawns zero further subprocesses.
    let calls_after_second = std::fs::read_to_string(&log).unwrap().lines().count();
    ensure(
        Cli::Antigravity,
        &program,
        std::path::Path::new("/x/exec-mcp"),
        &home,
    );
    assert_eq!(
        std::fs::read_to_string(&log).unwrap().lines().count(),
        calls_after_second
    );
}
