//! Least-privilege MCP tool configuration for supported CLI agents.
//!
//! Configures discrete, explicit permissions for Exec memory tools only:
//! - memory_retrieve
//! - memory_overview
//! - memory_remember
//!
//! Never uses --dangerously-skip-permissions or unrestricted mcp(*).

use std::fs;
use std::path::Path;

use chrono::Utc;
use exec_memory_protocol::types::{SourceMcpConfigResult, SourceMcpToolsStatus};
use serde_json::{json, Value};

use crate::contracts::SourceError;

pub const MEMORY_TOOLS: &[&str] = &["memory_retrieve", "memory_overview", "memory_remember"];

// Exact retired grants are removed on explicit reconfiguration.
const RETIRED_MEMORY_TOOLS: &[&str] = &[
    "memory_search",
    "memory_get",
    "memory_feedback",
    "trajectory_outcome",
];

/// Summarizes which Exec memory tools an agent already pre-approves.
fn tools_status(approved: impl Fn(&str) -> bool, has_retired_grants: bool) -> SourceMcpToolsStatus {
    let missing_tools: Vec<String> = MEMORY_TOOLS
        .iter()
        .filter(|tool| !approved(tool))
        .map(|tool| (*tool).to_string())
        .collect();
    if missing_tools.is_empty() {
        if has_retired_grants {
            SourceMcpToolsStatus::Outdated
        } else {
            SourceMcpToolsStatus::Configured
        }
    } else if missing_tools.len() == MEMORY_TOOLS.len() {
        SourceMcpToolsStatus::NotConfigured
    } else {
        SourceMcpToolsStatus::Partial { missing_tools }
    }
}

fn read_json(path: &Path) -> Value {
    fs::read_to_string(path)
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_else(|| json!({}))
}

/// Read-only probe of Antigravity's pre-approved Exec memory tools.
pub fn antigravity_memory_tools_status(user_home: &Path) -> SourceMcpToolsStatus {
    let settings_dir = user_home.join(".gemini").join("antigravity-cli");
    if !settings_dir.is_dir() {
        return SourceMcpToolsStatus::AgentNotInitialized;
    }
    let data = read_json(&settings_dir.join("settings.json"));
    let allow = data
        .pointer("/permissions/allow")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let approved = |tool: &str| {
        let permission = format!("mcp(exec/{tool})");
        allow
            .iter()
            .any(|value| value.as_str() == Some(&permission))
    };
    tools_status(
        approved,
        RETIRED_MEMORY_TOOLS.iter().any(|tool| approved(tool)),
    )
}

/// Read-only probe of Factory Droid's pre-approved Exec memory tools.
pub fn droid_memory_tools_status(user_home: &Path) -> SourceMcpToolsStatus {
    let factory_dir = user_home.join(".factory");
    if !factory_dir.is_dir() {
        return SourceMcpToolsStatus::AgentNotInitialized;
    }
    let data = read_json(&factory_dir.join("mcp.json"));
    let tools = data
        .pointer("/persistentPermissions/tools/exec")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    tools_status(
        |tool| tools.contains_key(tool),
        RETIRED_MEMORY_TOOLS
            .iter()
            .any(|tool| tools.contains_key(*tool)),
    )
}

pub fn configure_antigravity_memory_tools(
    user_home: &Path,
) -> Result<SourceMcpConfigResult, SourceError> {
    let settings_dir = user_home.join(".gemini").join("antigravity-cli");
    let settings_path = settings_dir.join("settings.json");

    if !settings_dir.is_dir() {
        return Ok(SourceMcpConfigResult::NeedsUserApproval {
            source_id: "antigravity".into(),
            guidance:
                "Antigravity CLI configuration not found. Run 'agy' first to initialize settings."
                    .into(),
        });
    }

    let mut data: Value = if settings_path.is_file() {
        let content = fs::read_to_string(&settings_path)?;
        serde_json::from_str(&content).unwrap_or_else(|_| json!({}))
    } else {
        json!({})
    };

    let permissions = data
        .as_object_mut()
        .ok_or_else(|| SourceError::InvalidCursor("settings.json root is not an object".into()))?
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
            .any(|tool| value.as_str() == Some(&format!("mcp(exec/{tool})")))
    });
    let mut added = 0;
    for tool in MEMORY_TOOLS {
        let perm_str = format!("mcp(exec/{tool})");
        if !allow.iter().any(|v| v.as_str() == Some(&perm_str)) {
            allow.push(Value::String(perm_str));
            added += 1;
        }
    }

    let formatted = serde_json::to_string_pretty(&data)?;
    fs::write(&settings_path, formatted)?;

    Ok(SourceMcpConfigResult::Configured {
        source_id: "antigravity".into(),
        details: Some(format!(
            "Configured least-privilege permissions for {added} new Exec memory tool(s)"
        )),
    })
}

pub fn configure_droid_memory_tools(
    user_home: &Path,
) -> Result<SourceMcpConfigResult, SourceError> {
    let factory_dir = user_home.join(".factory");
    let mcp_path = factory_dir.join("mcp.json");

    if !factory_dir.is_dir() {
        return Ok(SourceMcpConfigResult::NeedsUserApproval {
            source_id: "droid".into(),
            guidance: "Factory Droid configuration not found. Run 'droid' first to initialize configuration.".into(),
        });
    }

    let mut data: Value = if mcp_path.is_file() {
        let content = fs::read_to_string(&mcp_path)?;
        serde_json::from_str(&content).unwrap_or_else(|_| json!({}))
    } else {
        json!({})
    };

    let root = data
        .as_object_mut()
        .ok_or_else(|| SourceError::InvalidCursor("mcp.json root is not an object".into()))?;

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
        .ok_or_else(|| {
            SourceError::InvalidCursor("persistentPermissions.tools.exec is not an object".into())
        })?;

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

    let formatted = serde_json::to_string_pretty(&data)?;
    fs::write(&mcp_path, formatted)?;

    Ok(SourceMcpConfigResult::Configured {
        source_id: "droid".into(),
        details: Some(format!(
            "Configured persistent permissions for {added} new Exec memory tool(s)"
        )),
    })
}

#[cfg(test)]
#[path = "mcp_config_tests.rs"]
mod tests;
