//! MCP connection discovery for terminal agents launched by Exec.
//!
//! Native launches receive required per-vendor configuration before reaching this helper.
//! Workers and arbitrary executables retain the existing best-effort registration path.
//! PATH and socket context identify the installed relay; native authority is verified
//! from the OS peer and its immediate parent, separately from external approvals.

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
    Antigravity,
    Hermes,
    PrimeAgent,
    KimiCode,
    Droid,
}

pub(super) fn detect_agent(program: &Path) -> Option<TerminalAgentKind> {
    let name = program.file_name()?.to_str()?;
    match name {
        "cursor-agent" => Some(TerminalAgentKind::Cursor),
        "copilot" => Some(TerminalAgentKind::Copilot),
        "qwen" => Some(TerminalAgentKind::QwenCode),
        "grok" => Some(TerminalAgentKind::GrokBuild),
        "agy" | "antigravity" => Some(TerminalAgentKind::Antigravity),
        "hermes" => Some(TerminalAgentKind::Hermes),
        "prime-agent" => Some(TerminalAgentKind::PrimeAgent),
        "kimi" => Some(TerminalAgentKind::KimiCode),
        "droid" => Some(TerminalAgentKind::Droid),
        _ => None,
    }
}

/// Native admission knows the provider even when an executable override has another basename.
pub(super) fn agent_for_launch(program: &Path, trusted: Option<&str>) -> Option<TerminalAgentKind> {
    let Some(id) = trusted else {
        return detect_agent(program);
    };
    match id {
        "cursor" => Some(TerminalAgentKind::Cursor),
        "copilot" => Some(TerminalAgentKind::Copilot),
        "qwen" | "qwen_code" => Some(TerminalAgentKind::QwenCode),
        "grok" | "grok_build" => Some(TerminalAgentKind::GrokBuild),
        "antigravity" | "antigravity_cli" => Some(TerminalAgentKind::Antigravity),
        "hermes" => Some(TerminalAgentKind::Hermes),
        "prime_agent" => Some(TerminalAgentKind::PrimeAgent),
        "kimi_code" => Some(TerminalAgentKind::KimiCode),
        "droid" => Some(TerminalAgentKind::Droid),
        _ => None,
    }
}

pub(super) fn managed_vendor_mcp_harness(provider_id: &str) -> Option<&'static str> {
    match provider_id {
        "antigravity" | "antigravity_cli" => Some("antigravity_cli"),
        "copilot" => Some("copilot"),
        "grok" | "grok_build" => Some("grok_build"),
        "qwen" | "qwen_code" => Some("qwen_code"),
        _ => None,
    }
}

/// The agents whose own configuration Exec registers `exec` in.
fn registration_for(agent: TerminalAgentKind) -> Option<Cli> {
    match agent {
        TerminalAgentKind::Copilot => Some(Cli::Copilot),
        TerminalAgentKind::QwenCode => Some(Cli::Qwen),
        TerminalAgentKind::GrokBuild => Some(Cli::Grok),
        TerminalAgentKind::Antigravity => Some(Cli::Antigravity),
        TerminalAgentKind::Cursor
        | TerminalAgentKind::Hermes
        | TerminalAgentKind::PrimeAgent
        | TerminalAgentKind::Droid
        | TerminalAgentKind::KimiCode => None,
    }
}

fn harness_id(agent: TerminalAgentKind) -> &'static str {
    match agent {
        TerminalAgentKind::Cursor => "cursor",
        TerminalAgentKind::Copilot => "copilot",
        TerminalAgentKind::QwenCode => "qwen_code",
        TerminalAgentKind::GrokBuild => "grok_build",
        TerminalAgentKind::Antigravity => "antigravity_cli",
        TerminalAgentKind::Hermes => "hermes",
        TerminalAgentKind::PrimeAgent => "prime_agent",
        TerminalAgentKind::KimiCode => "kimi_code",
        TerminalAgentKind::Droid => "droid",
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
    /// Add nonsecret process context and best-effort legacy registration.
    /// Required native configuration has already succeeded at admission.
    pub(super) fn prepare(
        program: &Path,
        cwd: &Path,
        trusted: Option<&str>,
        native_mcp_configured: bool,
        register_exec_mcp: bool,
        home_root: Option<&Path>,
        explicit_stub: Option<&Path>,
    ) -> Option<Self> {
        if !register_exec_mcp {
            return None;
        }
        let agent = agent_for_launch(program, trusted)?;
        let stub = explicit_stub
            .map(Path::to_path_buf)
            .or_else(mcp_registration::stub_from_environment)?;
        if !native_mcp_configured && agent == TerminalAgentKind::Cursor {
            let written = super::browser_mcp_config::write_cursor_config(cwd);
            if written.is_err() {
                tracing::warn!(target: "execd", cli = "cursor", "agent tools configuration skipped");
            }
        } else if !native_mcp_configured && agent == TerminalAgentKind::Droid {
            if super::browser_mcp_config::write_droid_config(cwd).is_err() {
                tracing::warn!(target: "execd", cli = "droid", "agent tools configuration skipped");
            }
        } else if let Some(cli) = registration_for(agent) {
            mcp_registration::preserve_legacy_from_worktree(cli, program, cwd);
            if let Some(home) = home_root {
                mcp_registration::ensure(cli, program, &stub, home);
            }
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
