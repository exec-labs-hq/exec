use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use portable_pty::CommandBuilder;

use super::{detect_agent, TerminalAgentKind, TerminalMcp};

fn scratch(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("exec-mcp-pty-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root
}

#[test]
fn cursor_configuration_contains_only_a_command() {
    let root = scratch("command-only");
    super::super::browser_mcp_config::write_cursor_config(&root).unwrap();
    let text = fs::read_to_string(root.join(".cursor/mcp.json")).unwrap();
    assert!(text.contains("\"exec-mcp\""));
    assert!(!text.contains("Bearer") && !text.contains("http"));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_terminal_agent_finds_the_stub_and_the_socket() {
    let route = TerminalMcp {
        stub_directory: PathBuf::from("/Applications/Exec.app/Contents/MacOS"),
        socket: Some(OsString::from("/data/mcp.sock")),
        cwd: PathBuf::from("/project"),
        harness_id: "cursor",
    };
    let mut command = CommandBuilder::new("cursor-agent");
    route.apply(&mut command, OsString::from("/usr/local/bin"));
    let paths: Vec<_> = std::env::split_paths(command.get_env("PATH").unwrap()).collect();
    assert_eq!(
        paths,
        [
            PathBuf::from("/Applications/Exec.app/Contents/MacOS"),
            PathBuf::from("/usr/local/bin")
        ]
    );
    assert_eq!(
        command.get_env("EXEC_MCP_SOCKET"),
        Some("/data/mcp.sock".as_ref())
    );
    assert_eq!(command.get_env("EXEC_HARNESS_ID"), Some("cursor".as_ref()));
}

#[test]
fn agent_detection_recognizes_all_curated_terminal_agents() {
    let cases = [
        ("cursor-agent", Some(TerminalAgentKind::Cursor)),
        ("copilot", Some(TerminalAgentKind::Copilot)),
        ("qwen", Some(TerminalAgentKind::QwenCode)),
        ("grok", Some(TerminalAgentKind::GrokBuild)),
        ("agy", Some(TerminalAgentKind::Antigravity)),
        ("antigravity", Some(TerminalAgentKind::Antigravity)),
        ("droid", Some(TerminalAgentKind::Droid)),
        ("hermes", Some(TerminalAgentKind::Hermes)),
        ("prime-agent", Some(TerminalAgentKind::PrimeAgent)),
        ("kimi", Some(TerminalAgentKind::KimiCode)),
        ("bash", None),
    ];
    for (name, expected) in cases {
        assert_eq!(
            detect_agent(&Path::new("/bin").join(name)),
            expected,
            "{name}"
        );
    }
}

#[test]
fn native_provider_identity_survives_executable_overrides() {
    use super::agent_for_launch;
    assert_eq!(
        agent_for_launch(std::path::Path::new("/bin/vendor-release"), Some("droid")),
        Some(TerminalAgentKind::Droid)
    );
    assert_eq!(
        agent_for_launch(std::path::Path::new("/bin/droid"), Some("unknown")),
        None
    );
}

#[cfg(unix)]
#[test]
fn terminal_agents_managed_twins_skip_exec_mcp_for_stock_and_override_names() {
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    use crate::pty::PtyLaunch;

    const CHILD_WORKSPACE: &str = "EXEC_MANAGED_PTY_MCP_TEST_WORKSPACE";
    if let Some(workspace) = std::env::var_os(CHILD_WORKSPACE).map(PathBuf::from) {
        for name in ["cursor-agent", "my-cursor-override"] {
            let command = PtyLaunch::agent(workspace.join(name), Vec::new())
                .with_workspace_registration("terminal:managed:cursor", &workspace)
                .into_command(workspace.clone())
                .unwrap();
            assert!(command.get_env("EXEC_MCP_PROJECT_ID").is_none(), "{name}");
            assert!(!workspace.join(".cursor/mcp.json").exists(), "{name}");
        }
        let command = PtyLaunch::agent(workspace.join("cursor-agent"), Vec::new())
            .with_workspace_registration("terminal:curated:cursor", &workspace)
            .into_command(workspace.clone())
            .unwrap();
        assert!(command.get_env("EXEC_MCP_PROJECT_ID").is_some());
        assert!(workspace.join(".cursor/mcp.json").is_file());
        return;
    }

    // Isolate the installed stub and its environment from parallel unit tests.
    let workspace = tempfile::tempdir().unwrap();
    let stub = workspace.path().join("exec-mcp");
    fs::write(&stub, b"").unwrap();
    fs::set_permissions(&stub, fs::Permissions::from_mode(0o700)).unwrap();
    let test = format!(
        "{}::terminal_agents_managed_twins_skip_exec_mcp_for_stock_and_override_names",
        module_path!().split_once("::").unwrap().1
    );
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &test])
        .env(CHILD_WORKSPACE, workspace.path())
        .env("EXEC_MCP_COMMAND", stub)
        .env_remove("EXEC_MCP_PROJECT_ID")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success() && stdout.contains("1 passed"),
        "{stdout}"
    );
}

#[cfg(unix)]
#[test]
fn fresh_managed_and_resumed_curated_vendor_launches_register_mcp_under_home_root() {
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Arc;

    use crate::pty::{PtyLaunch, TerminalToolGrants, TerminalToolScope};

    let root = tempfile::tempdir().unwrap();
    let worktree = root.path().join("worktree");
    let home_fresh = root.path().join("home-fresh");
    let home_resume = root.path().join("home-resume");
    fs::create_dir_all(&worktree).unwrap();
    fs::create_dir_all(home_fresh.join(".gemini/antigravity-cli")).unwrap();
    fs::create_dir_all(home_resume.join(".gemini/antigravity-cli")).unwrap();

    let stub = root.path().join("exec-mcp");
    fs::write(&stub, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&stub, fs::Permissions::from_mode(0o700)).unwrap();

    let calls_log = root.path().join("vendor-calls.jsonl");
    let vendor = root.path().join("vendor-cli-override");
    let script = format!(
        "#!/usr/bin/python3\nimport json, os, sys\nwith open({log}, 'a') as fh:\n    fh.write(json.dumps({{'argv': sys.argv[1:], 'home': os.environ.get('HOME')}}) + '\\n')\nif sys.argv[1:3] == ['mcp', 'list']:\n    print(json.dumps({{'mcpServers': {{}}}}))\n",
        log = serde_json::to_string(calls_log.to_str().unwrap()).unwrap(),
    );
    fs::write(&vendor, script).unwrap();
    fs::set_permissions(&vendor, fs::Permissions::from_mode(0o700)).unwrap();

    // Fresh `terminal:managed:antigravity_cli` & `terminal:managed:copilot` reach `mcp_registration::ensure`.
    for agent_id in [
        "terminal:managed:antigravity_cli",
        "terminal:managed:copilot",
        "terminal:managed:grok_build",
    ] {
        let cmd = PtyLaunch::agent(vendor.clone(), Vec::new())
            .with_workspace_registration(agent_id, &worktree)
            .with_home_root(home_fresh.clone())
            .with_mcp_stub(stub.clone())
            .into_command(worktree.clone())
            .unwrap();
        assert!(cmd.get_env("EXEC_MCP_PROJECT_ID").is_some(), "{agent_id}");
    }
    let fresh_settings: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(home_fresh.join(".gemini/antigravity-cli/settings.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        fresh_settings["permissions"]["allow"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    let logged = fs::read_to_string(&calls_log).unwrap();
    assert!(logged.contains("exec-mcp"), "{logged}");
    assert!(
        logged.contains(home_fresh.to_str().unwrap()),
        "vendor CLI received configured home_root: {logged}"
    );

    // Scoped per-session harnesses (`claude_code`, `codex`, `pi`) still skip global CLI MCP on fresh terminal launch.
    for scoped in [
        "terminal:managed:claude_code",
        "terminal:managed:codex",
        "terminal:managed:pi",
    ] {
        let cmd = PtyLaunch::agent(vendor.clone(), Vec::new())
            .with_workspace_registration(scoped, &worktree)
            .with_home_root(home_fresh.clone())
            .with_mcp_stub(stub.clone())
            .into_command(worktree.clone())
            .unwrap();
        assert!(cmd.get_env("EXEC_MCP_PROJECT_ID").is_none(), "{scoped}");
    }

    // Resumed `terminal:curated:antigravity` with `trusted_harness == Some("antigravity_cli")` ALSO grants worker tools.
    let grants = Arc::new(TerminalToolGrants::default());
    let (_, grant) = grants
        .issue(
            TerminalToolScope {
                user_id: "u".into(),
                account_epoch: 1,
                thread_id: "t".into(),
                terminal_id: "term-1".into(),
                project_id: "p".into(),
                workspace_path: worktree.to_string_lossy().into_owned(),
                harness_id: "antigravity_cli".into(),
                capability_id: String::new(),
                expires_at_ms: 0,
            },
            Arc::new(|| true),
        )
        .unwrap();
    let resumed_cmd = PtyLaunch::agent(vendor, vec!["--conversation".into(), "s1".into()])
        .with_workspace_registration("terminal:curated:antigravity", &worktree)
        .with_home_root(home_resume.clone())
        .with_mcp_stub(stub)
        .with_tool_grant(None, grant)
        .into_command(worktree)
        .unwrap();
    assert_eq!(
        resumed_cmd.get_env("EXEC_HARNESS_ID"),
        Some("antigravity_cli".as_ref())
    );
    let resume_settings: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(home_resume.join(".gemini/antigravity-cli/settings.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        resume_settings["permissions"]["allow"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
}
