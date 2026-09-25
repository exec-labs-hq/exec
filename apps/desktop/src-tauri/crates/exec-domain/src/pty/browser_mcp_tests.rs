use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use portable_pty::CommandBuilder;

use super::{detect_agent, TerminalAgentKind, TerminalBrowserMcp};

fn scratch(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("exec-browser-mcp-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root
}

#[test]
fn cursor_configuration_contains_only_a_command() {
    let root = scratch("command-only");
    super::super::browser_mcp_config::write_cursor_config(&root).unwrap();
    let text = fs::read_to_string(root.join(".cursor/mcp.json")).unwrap();
    assert!(text.contains("exec-browser-mcp"));
    assert!(!text.contains("Bearer"));
    assert!(!text.contains("private-token"));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn cursor_route_sets_only_the_needed_environment() {
    let root = scratch("environment");
    let route = TerminalBrowserMcp {
        url: "http://127.0.0.1:7000/mcp".into(),
        token: "private-token".into(),
        bridge_directory: Some(root.clone()),
        teardown: None,
    };
    let mut command = CommandBuilder::new("cursor-agent");
    route
        .apply(&mut command, OsString::from("/usr/local/bin"))
        .unwrap();
    assert_eq!(
        command.get_env("EXEC_BROWSER_MCP_URL"),
        Some("http://127.0.0.1:7000/mcp".as_ref())
    );
    assert_eq!(
        command.get_env("EXEC_BROWSER_MCP_TOKEN"),
        Some("private-token".as_ref())
    );
    let paths: Vec<_> = std::env::split_paths(command.get_env("PATH").unwrap()).collect();
    assert_eq!(paths.first(), Some(&root));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn agent_detection_recognizes_all_curated_terminal_agents() {
    assert_eq!(detect_agent(Path::new("/bin/cursor-agent")), Some(TerminalAgentKind::Cursor));
    assert_eq!(detect_agent(Path::new("/bin/copilot")), Some(TerminalAgentKind::Copilot));
    assert_eq!(detect_agent(Path::new("/bin/qwen")), Some(TerminalAgentKind::QwenCode));
    assert_eq!(detect_agent(Path::new("/bin/grok")), Some(TerminalAgentKind::GrokBuild));
    assert_eq!(detect_agent(Path::new("/bin/command-code")), Some(TerminalAgentKind::CommandCode));
    assert_eq!(detect_agent(Path::new("/bin/agy")), Some(TerminalAgentKind::Antigravity));
    assert_eq!(detect_agent(Path::new("/bin/antigravity")), Some(TerminalAgentKind::Antigravity));
    assert_eq!(detect_agent(Path::new("/bin/droid")), Some(TerminalAgentKind::Droid));
    assert_eq!(detect_agent(Path::new("/bin/hermes")), Some(TerminalAgentKind::Hermes));
    assert_eq!(detect_agent(Path::new("/bin/prime-agent")), Some(TerminalAgentKind::PrimeAgent));
    assert_eq!(detect_agent(Path::new("/bin/kimi")), Some(TerminalAgentKind::KimiCode));
    assert_eq!(detect_agent(Path::new("/bin/bash")), None);
}
