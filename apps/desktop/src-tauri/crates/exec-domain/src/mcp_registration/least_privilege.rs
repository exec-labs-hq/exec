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

use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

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
            if !fs::symlink_metadata(&path)
                .is_ok_and(|meta| !meta.file_type().is_symlink() && meta.is_file())
            {
                return false;
            }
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
    static SETTINGS_LOCK: Mutex<()> = Mutex::new(());
    static NEXT_TMP_ID: AtomicU64 = AtomicU64::new(0);

    let _guard = SETTINGS_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let gemini_dir = user_home.join(".gemini");
    let gemini_meta = fs::symlink_metadata(&gemini_dir).map_err(|_| {
        "Antigravity CLI configuration not found. Run 'agy' first to initialize settings."
            .to_string()
    })?;
    if gemini_meta.file_type().is_symlink() || !gemini_meta.is_dir() {
        return Err("Antigravity CLI configuration directory is invalid.".into());
    }
    let settings_dir = gemini_dir.join("antigravity-cli");
    let dir_meta = fs::symlink_metadata(&settings_dir).map_err(|_| {
        "Antigravity CLI configuration not found. Run 'agy' first to initialize settings."
            .to_string()
    })?;
    if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
        return Err("Antigravity CLI configuration directory is invalid.".into());
    }

    let settings_path = settings_dir.join("settings.json");
    let (mut data, mode) = read_settings_object(&settings_path)?;
    let root = data
        .as_object_mut()
        .ok_or_else(|| "settings.json root is not an object".to_string())?;
    if let Some(existing_permissions) = root.get("permissions") {
        let perms_obj = existing_permissions
            .as_object()
            .ok_or_else(|| "settings.json permissions is not an object".to_string())?;
        if let Some(existing_allow) = perms_obj.get("allow") {
            if !existing_allow.is_array() {
                return Err("settings.json permissions.allow is not a list".into());
            }
        }
    }
    let permissions = root
        .entry("permissions")
        .or_insert_with(|| json!({ "allow": [] }));
    let allow = permissions
        .as_object_mut()
        .ok_or_else(|| "settings.json permissions is not an object".to_string())?
        .entry("allow")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(|| "settings.json permissions.allow is not a list".to_string())?;
    let before = allow.clone();
    let added = change(allow)?;
    if *allow == before {
        return Ok(added);
    }

    let formatted = serde_json::to_string_pretty(&data)
        .map_err(|e| format!("Failed to format settings.json: {e}"))?;
    let counter = NEXT_TMP_ID.fetch_add(1, Ordering::Relaxed);
    let staged = settings_dir.join(format!(
        ".settings.json.exec-tmp.{}.{counter}",
        std::process::id()
    ));
    write_staged_settings(&staged, &settings_path, formatted.as_bytes(), mode)?;
    Ok(added)
}

fn read_settings_object(settings_path: &Path) -> Result<(Value, u32), String> {
    match fs::symlink_metadata(settings_path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("Refusing to modify symlinked settings.json.".into());
            }
            if !meta.is_file() {
                return Err("settings.json is not a regular file.".into());
            }
            #[cfg(unix)]
            let mode = {
                use std::os::unix::fs::PermissionsExt;
                meta.permissions().mode() & 0o777
            };
            #[cfg(not(unix))]
            let mode = 0o600;
            let content = read_regular_string(settings_path)?;
            if content.is_empty() {
                return Ok((json!({}), mode));
            }
            let parsed: Value = serde_json::from_str(&content)
                .map_err(|e| format!("Failed to parse settings.json: {e}"))?;
            Ok((parsed, mode))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok((json!({}), 0o600)),
        Err(err) => Err(format!("Failed to inspect settings.json: {err}")),
    }
}

fn read_regular_string(path: &Path) -> Result<String, String> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options
        .open(path)
        .map_err(|e| format!("Failed to read settings.json: {e}"))?;
    let mut content = String::new();
    file.read_to_string(&mut content)
        .map_err(|e| format!("Failed to read settings.json: {e}"))?;
    Ok(content)
}

fn write_staged_settings(
    staged: &Path,
    settings_path: &Path,
    bytes: &[u8],
    mode: u32,
) -> Result<(), String> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(mode).custom_flags(libc::O_NOFOLLOW);
    }
    #[cfg(not(unix))]
    let _ = mode;
    let mut file = options
        .open(staged)
        .map_err(|e| format!("Failed to write settings.json: {e}"))?;
    let outcome = (|| -> Result<(), String> {
        file.write_all(bytes)
            .map_err(|e| format!("Failed to write settings.json: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(mode))
                .map_err(|e| format!("Failed to write settings.json: {e}"))?;
        }
        file.sync_all()
            .map_err(|e| format!("Failed to write settings.json: {e}"))?;
        drop(file);
        fs::rename(staged, settings_path).map_err(|e| format!("Failed to write settings.json: {e}"))
    })();
    if outcome.is_err() {
        let _ = fs::remove_file(staged);
    }
    outcome
}

#[cfg(test)]
#[path = "least_privilege_tests.rs"]
mod tests;
