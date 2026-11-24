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
