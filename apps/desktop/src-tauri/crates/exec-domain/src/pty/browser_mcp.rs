//! Exec's MCP server for agents Exec launches in a terminal.
//!
//! Cursor reads a per-worktree `.cursor/mcp.json`; the other supported agents
//! read their own user-wide configuration (`crate::mcp_registration`). Either
//! way the entry is only the path to `exec-mcp`. The terminal also gets the
//! stub's directory on PATH (Cursor's entry names it by program name) and
//! `EXEC_MCP_SOCKET`, so the stub reaches this execd.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use portable_pty::CommandBuilder;

use crate::mcp_registration::{self, Cli};

const SOCKET_ENV: &str = "EXEC_MCP_SOCKET";
const HARNESS_ENV: &str = "EXEC_HARNESS_ID";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TerminalAgentKind {
    Cursor,
    Copilot,
    QwenCode,
    GrokBuild,
    CommandCode,
    Antigravity,
    Droid,
    Hermes,
    PrimeAgent,
    KimiCode,
}

pub(super) fn detect_agent(program: &Path) -> Option<TerminalAgentKind> {
    let name = program.file_name()?.to_str()?;
    match name {
        "cursor-agent" => Some(TerminalAgentKind::Cursor),
        "copilot" => Some(TerminalAgentKind::Copilot),
        "qwen" => Some(TerminalAgentKind::QwenCode),
        "grok" => Some(TerminalAgentKind::GrokBuild),
        "command-code" => Some(TerminalAgentKind::CommandCode),
        "agy" | "antigravity" => Some(TerminalAgentKind::Antigravity),
        "droid" => Some(TerminalAgentKind::Droid),
        "hermes" => Some(TerminalAgentKind::Hermes),
        "prime-agent" => Some(TerminalAgentKind::PrimeAgent),
        "kimi" => Some(TerminalAgentKind::KimiCode),
        _ => None,
    }
}

/// The agents whose own configuration Exec registers `exec` in.
fn registration_for(agent: TerminalAgentKind) -> Option<Cli> {
    match agent {
        TerminalAgentKind::Copilot => Some(Cli::Copilot),
        TerminalAgentKind::QwenCode => Some(Cli::Qwen),
        TerminalAgentKind::GrokBuild => Some(Cli::Grok),
        TerminalAgentKind::CommandCode => Some(Cli::CommandCode),
        TerminalAgentKind::Antigravity => Some(Cli::Antigravity),
        TerminalAgentKind::Droid => Some(Cli::Droid),
        TerminalAgentKind::Cursor
        | TerminalAgentKind::Hermes
        | TerminalAgentKind::PrimeAgent
        | TerminalAgentKind::KimiCode => None,
    }
}

fn harness_id(agent: TerminalAgentKind) -> &'static str {
    match agent {
        TerminalAgentKind::Cursor => "cursor",
        TerminalAgentKind::Copilot => "copilot",
        TerminalAgentKind::QwenCode => "qwen_code",
        TerminalAgentKind::GrokBuild => "grok_build",
        TerminalAgentKind::CommandCode => "command_code",
        TerminalAgentKind::Antigravity => "antigravity_cli",
        TerminalAgentKind::Droid => "droid",
        TerminalAgentKind::Hermes => "hermes",
        TerminalAgentKind::PrimeAgent => "prime_agent",
        TerminalAgentKind::KimiCode => "kimi_code",
    }
}

/// Exec's MCP server, prepared for one terminal agent launch.
pub(super) struct TerminalMcp {
    stub_directory: PathBuf,
    socket: Option<OsString>,
    cwd: PathBuf,
    harness_id: &'static str,
}

impl TerminalMcp {
    /// Configure `program` to find `exec`, when it is a supported agent and
    /// Exec installed the stub. A configuration failure costs the agent its
    /// Exec tools, never its launch.
    pub(super) fn prepare(program: &Path, cwd: &Path) -> Option<Self> {
        let agent = detect_agent(program)?;
        let stub = mcp_registration::stub_from_environment()?;
        if agent == TerminalAgentKind::Cursor {
            if let Err(error) = super::browser_mcp_config::write_cursor_config(cwd) {
                eprintln!("[execd] agent tools: Cursor configuration skipped: {error}");
            }
        } else if let Some(cli) = registration_for(agent) {
            mcp_registration::remove_legacy_from_worktree(cli, program, cwd);
            mcp_registration::ensure(cli, program, &stub);
        }
        Some(Self {
            stub_directory: stub.parent()?.to_path_buf(),
            socket: std::env::var_os(SOCKET_ENV),
            cwd: cwd.to_path_buf(),
            harness_id: harness_id(agent),
        })
    }

    pub(super) fn apply(&self, command: &mut CommandBuilder, current_path: OsString) {
        let path = std::env::join_paths(
            std::iter::once(self.stub_directory.clone())
                .chain(std::env::split_paths(&current_path)),
        )
        .unwrap_or(current_path);
        command.env("PATH", path);
        if let Some(socket) = &self.socket {
            command.env(SOCKET_ENV, socket);
        }
        let project_id = self.cwd.to_string_lossy().to_string();
        command.env("EXEC_PROJECT_ID", &project_id);
        command.env("EXEC_MCP_PROJECT_ID", &project_id);
        command.env(HARNESS_ENV, self.harness_id);
    }
}

#[cfg(test)]
#[path = "browser_mcp_tests.rs"]
mod browser_mcp_tests;
