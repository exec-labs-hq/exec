//! MCP readiness and health probing for external CLIs.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use super::tool_path;
use crate::common::bounded_command::run_bounded;

const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_OUTPUT_BYTES: usize = 64 * 1024;

/// Readiness status for an agent CLI's MCP configuration.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum McpReadiness {
    Ready,
    PermissionRequired { guidance: String },
    NotConfigured,
    Unavailable(String),
}

/// Evaluates Antigravity CLI output for MCP readiness or auto-denial under safe permission policy.
pub fn evaluate_antigravity_mcp_output(stdout: &str, stderr: &str) -> McpReadiness {
    let lower_out = stdout.to_ascii_lowercase();
    let lower_err = stderr.to_ascii_lowercase();
    if lower_out.contains("auto-denied")
        || lower_err.contains("auto-denied")
        || (lower_err.contains("permission") && lower_err.contains("denied"))
    {
        return McpReadiness::PermissionRequired {
            guidance: "Antigravity auto-denied MCP tools under its safe permission policy. Run 'agy' interactively to approve MCP permissions for 'exec', or configure permissions in Antigravity settings.".into(),
        };
    }
    if !lower_out.contains("exec") {
        return McpReadiness::NotConfigured;
    }
    McpReadiness::Ready
}

/// Bounded MCP readiness probe for Antigravity.
pub fn probe_antigravity_mcp_readiness(program: &Path) -> McpReadiness {
    let mut command = Command::new(program);
    command.args(["mcp", "list"]);
    if let Some(path) = tool_path() {
        command.env("PATH", path);
    }
    match run_bounded(command, TIMEOUT, MAX_OUTPUT_BYTES) {
        Ok(output) if output.is_success() => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);
            evaluate_antigravity_mcp_output(&stdout, &stderr)
        }
        Ok(output) => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);
            let evaluated = evaluate_antigravity_mcp_output(&stdout, &stderr);
            if matches!(evaluated, McpReadiness::PermissionRequired { .. }) {
                evaluated
            } else {
                McpReadiness::Unavailable(output.combined_text())
            }
        }
        Err(err) => McpReadiness::Unavailable(err.to_string()),
    }
}
