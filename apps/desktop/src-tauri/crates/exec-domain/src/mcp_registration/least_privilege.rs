//! Idempotent, harness-specific preparation of least-privilege memory tools.
//!
//! Configures explicit permissions for Exec memory tools only:
//! - memory_retrieve
//! - memory_overview
//! - memory_remember
//!
//! Never uses --dangerously-skip-permissions, unrestricted mcp(*), or hidden automatic grants.

use std::fs;
use std::path::Path;

use chrono::Utc;
use serde_json::{json, Value};

use super::Cli;

pub const MEMORY_TOOLS: &[&str] = &["memory_retrieve", "memory_overview", "memory_remember"];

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
        Cli::Droid => configure_droid(user_home),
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
        Cli::Droid => {
            let path = user_home.join(".factory/mcp.json");
            fs::read_to_string(&path)
                .ok()
                .and_then(|c| serde_json::from_str::<Value>(&c).ok())
                .and_then(|v| {
                    let exec_tools = v
                        .get("persistentPermissions")?
                        .get("tools")?
                        .get("exec")?
                        .as_object()?;
                    Some(
                        MEMORY_TOOLS.iter().all(|t| exec_tools.contains_key(*t))
                            && !RETIRED_MEMORY_TOOLS
                                .iter()
                                .any(|t| exec_tools.contains_key(*t)),
                    )
                })
                .unwrap_or(false)
        }
        _ => false,
    }
}

fn configure_antigravity(user_home: &Path) -> Result<String, String> {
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

    let allow_arr = permissions
        .as_object_mut()
        .and_then(|p| p.get_mut("allow"))
        .and_then(|a| a.as_array_mut());

    let allow = match allow_arr {
        Some(a) => a,
        None => {
            permissions["allow"] = json!([]);
            permissions["allow"].as_array_mut().unwrap()
        }
    };

    allow.retain(|value| {
        !RETIRED_MEMORY_TOOLS
            .iter()
            .any(|tool| value.as_str() == Some(format!("mcp(exec/{tool})").as_str()))
    });
    let mut added = 0;
    for tool in MEMORY_TOOLS {
        let perm_str = format!("mcp(exec/{tool})");
        if !allow.iter().any(|v| v.as_str() == Some(&perm_str)) {
            allow.push(Value::String(perm_str));
            added += 1;
        }
    }

    let formatted = serde_json::to_string_pretty(&data)
        .map_err(|e| format!("Failed to format settings.json: {e}"))?;
    fs::write(&settings_path, formatted)
        .map_err(|e| format!("Failed to write settings.json: {e}"))?;

    Ok(format!(
        "Configured least-privilege permissions for {added} new Exec memory tool(s) in Antigravity"
    ))
}

fn configure_droid(user_home: &Path) -> Result<String, String> {
    let factory_dir = user_home.join(".factory");
    let mcp_path = factory_dir.join("mcp.json");

    if !factory_dir.is_dir() {
        return Err(
            "Factory Droid configuration not found. Run 'droid' first to initialize configuration."
                .into(),
        );
    }

    let mut data: Value = if mcp_path.is_file() {
        let content =
            fs::read_to_string(&mcp_path).map_err(|e| format!("Failed to read mcp.json: {e}"))?;
        serde_json::from_str(&content).unwrap_or_else(|_| json!({}))
    } else {
        json!({})
    };

    let root = data
        .as_object_mut()
        .ok_or_else(|| "mcp.json root is not an object".to_string())?;

    let persistent = root
        .entry("persistentPermissions")
        .or_insert_with(|| json!({ "tools": {} }));

    let tools_obj = persistent.as_object_mut().and_then(|p| {
        p.entry("tools")
            .or_insert_with(|| json!({}))
            .as_object_mut()
    });

    let tools = match tools_obj {
        Some(t) => t,
        None => {
            persistent["tools"] = json!({});
            persistent["tools"].as_object_mut().unwrap()
        }
    };

    let exec_tools = tools
        .entry("exec")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| "persistentPermissions.tools.exec is not an object".to_string())?;

    for tool in RETIRED_MEMORY_TOOLS {
        exec_tools.remove(*tool);
    }
    let now_iso = Utc::now().to_rfc3339();
    let mut added = 0;
    for tool in MEMORY_TOOLS {
        if !exec_tools.contains_key(*tool) {
            exec_tools.insert(
                (*tool).to_string(),
                json!({
                    "approvedAt": now_iso,
                    "impactLevel": "low"
                }),
            );
            added += 1;
        }
    }

    let formatted = serde_json::to_string_pretty(&data)
        .map_err(|e| format!("Failed to format mcp.json: {e}"))?;
    fs::write(&mcp_path, formatted).map_err(|e| format!("Failed to write mcp.json: {e}"))?;

    Ok(format!(
        "Configured persistent permissions for {added} new Exec memory tool(s) in Droid"
    ))
}

#[cfg(test)]
#[path = "least_privilege_tests.rs"]
mod tests;
