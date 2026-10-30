//! Idempotent, harness-specific preparation of least-privilege memory tools.
//!
//! Configures explicit permissions for Exec memory tools only:
//! - memory_retrieve
//! - memory_overview
//! - memory_remember
//!
//! Never uses --dangerously-skip-permissions or unrestricted mcp(*).
//!
//! The memory tools are granted only when a person sets them up. The worker tools below are
//! different: they are the way an agent Exec started reports back to Exec, and Exec's server lists
//! them only to a process holding its per-worker capability. Without a grant every report waits
//! on a permission menu that nobody is watching, so Exec grants exactly these four when it
//! registers its server.

use std::fs;
use std::path::Path;

use serde_json::{json, Value};

use super::Cli;

pub const MEMORY_TOOLS: &[&str] = &["memory_retrieve", "memory_overview", "memory_remember"];

/// What a worker needs to read its inbox, report, wait and read a long result in full. The tools that
/// start, stop or promote other agents are not here: a worker that has them asks its person.
pub const WORKER_TOOLS: &[&str] = &[
    "orchestration_status",
    "orchestration_send",
    "orchestration_wait",
    "orchestration_report",
];

// Cleanup identifiers only; these tools cannot be registered or called.
const RETIRED_MEMORY_TOOLS: &[&str] = &[
    "memory_search",
    "memory_get",
    "memory_feedback",
    "trajectory_outcome",
];

/// Prepares least-privilege permissions for Exec memory tools in the agent CLI configuration.
pub fn prepare_least_privilege_memory_tools(cli: Cli, user_home: &Path) -> Result<String, String> {
    match cli {
        Cli::Antigravity => configure_antigravity(user_home),
        other => Err(format!(
            "Least-privilege MCP tool configuration is not supported for {other:?}"
        )),
    }
}

/// Checks whether least-privilege memory tools are configured for the CLI.
pub fn is_least_privilege_configured(cli: Cli, user_home: &Path) -> bool {
    match cli {
        Cli::Antigravity => {
            let path = user_home.join(".gemini/antigravity-cli/settings.json");
            fs::read_to_string(&path)
                .ok()
                .and_then(|c| serde_json::from_str::<Value>(&c).ok())
                .and_then(|v| {
                    let allow = v.get("permissions")?.get("allow")?.as_array()?;
                    let current = MEMORY_TOOLS.iter().all(|t| {
                        let perm = format!("mcp(exec/{t})");
                        allow.iter().any(|p| p.as_str() == Some(&perm))
                    });
                    let retired = RETIRED_MEMORY_TOOLS.iter().any(|tool| {
                        let permission = format!("mcp(exec/{tool})");
                        allow
                            .iter()
                            .any(|value| value.as_str() == Some(&permission))
                    });
                    Some(current && !retired)
                })
                .unwrap_or(false)
        }
        _ => false,
    }
}

/// Grants the worker tools in the CLI's configuration. Returns how many were not there yet.
pub fn allow_worker_tools(cli: Cli, user_home: &Path) -> Result<usize, String> {
    match cli {
        Cli::Antigravity => {
            update_antigravity_allow_list(user_home, |allow| Ok(grant(allow, WORKER_TOOLS)))
        }
        other => Err(format!(
            "Worker tool configuration is not supported for {other:?}"
        )),
    }
}

fn configure_antigravity(user_home: &Path) -> Result<String, String> {
    let added = update_antigravity_allow_list(user_home, |allow| {
        allow.retain(|value| {
            !RETIRED_MEMORY_TOOLS
                .iter()
                .any(|tool| value.as_str() == Some(format!("mcp(exec/{tool})").as_str()))
        });
        Ok(grant(allow, MEMORY_TOOLS))
    })?;
    Ok(format!(
        "Configured least-privilege permissions for {added} new Exec memory tool(s) in Antigravity"
    ))
}

/// Adds `mcp(exec/<tool>)` for each tool that is not granted yet and returns how many it added.
fn grant(allow: &mut Vec<Value>, tools: &[&str]) -> usize {
    let mut added = 0;
    for tool in tools {
        let permission = format!("mcp(exec/{tool})");
        if !allow.iter().any(|v| v.as_str() == Some(&permission)) {
            allow.push(Value::String(permission));
            added += 1;
        }
    }
    added
}

/// Reads Antigravity's `settings.json`, lets `change` edit its `permissions.allow` list, and writes
/// the file back only when the list changed, through a temporary file so Antigravity never reads a
/// half-written settings file. Every other key is kept as it was.
fn update_antigravity_allow_list(
    user_home: &Path,
    change: impl FnOnce(&mut Vec<Value>) -> Result<usize, String>,
) -> Result<usize, String> {
    let settings_dir = user_home.join(".gemini").join("antigravity-cli");
    let settings_path = settings_dir.join("settings.json");

    if !settings_dir.is_dir() {
        return Err(
            "Antigravity CLI configuration not found. Run 'agy' first to initialize settings."
                .into(),
        );
    }

    let mut data: Value = if settings_path.is_file() {
        let content = fs::read_to_string(&settings_path)
            .map_err(|e| format!("Failed to read settings.json: {e}"))?;
        serde_json::from_str(&content).unwrap_or_else(|_| json!({}))
    } else {
        json!({})
    };

    let permissions = data
        .as_object_mut()
        .ok_or_else(|| "settings.json root is not an object".to_string())?
        .entry("permissions")
        .or_insert_with(|| json!({ "allow": [] }));
    if !permissions.get("allow").is_some_and(Value::is_array) {
        permissions["allow"] = json!([]);
    }
    let allow = permissions["allow"]
        .as_array_mut()
        .ok_or_else(|| "settings.json permissions.allow is not a list".to_string())?;
    let before = allow.clone();
    let added = change(allow)?;
    if *allow == before {
        return Ok(added);
    }

    let formatted = serde_json::to_string_pretty(&data)
        .map_err(|e| format!("Failed to format settings.json: {e}"))?;
    let staged = settings_dir.join(".settings.json.exec-tmp");
    fs::write(&staged, formatted).map_err(|e| format!("Failed to write settings.json: {e}"))?;
    fs::rename(&staged, &settings_path).map_err(|e| {
        let _ = fs::remove_file(&staged);
        format!("Failed to write settings.json: {e}")
    })?;
    Ok(added)
}

#[cfg(test)]
#[path = "least_privilege_tests.rs"]
mod tests;
