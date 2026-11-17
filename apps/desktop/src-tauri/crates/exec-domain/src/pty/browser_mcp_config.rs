//! Race-aware, command-only project MCP configuration for Exec's MCP server.

use std::fs::{File, Permissions};
use std::io::Write;
use std::path::Path;

use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::browser_mcp_fs::Directory;

use crate::mcp_registration::SERVER_NAME;

/// Cursor resolves the stub by name on the terminal's PATH (`browser_mcp.rs`).
const STUB_NAME: &str = "exec-mcp";
/// What an older Exec wrote here, removed when found exactly as written.
const LEGACY_NAME: &str = "exec-browser";
const LEGACY_STUB_NAME: &str = "exec-browser-mcp";
const MAX_CONFIG_BYTES: u64 = 1_048_576;

struct ConfigSnapshot {
    raw: Option<Vec<u8>>,
    permissions: Option<Permissions>,
}

pub(super) fn write_cursor_config(worktree: &Path) -> Result<(), String> {
    let directory = Directory::open_cursor(worktree).map_err(|_| unavailable())?;
    write_config(&directory, merge_cursor_server)
}

pub(super) fn write_native_cursor_config(worktree: &Path) -> Result<(), String> {
    let directory = Directory::open_cursor(worktree).map_err(|_| unavailable())?;
    write_config(&directory, merge_native_cursor_server)
}

pub(super) fn write_droid_config(worktree: &Path) -> Result<(), String> {
    Directory::open_droid(worktree)
        .map_err(|_| unavailable())
        .and_then(|directory| write_config(&directory, merge_droid_server))
        .map_err(|_| "The Droid MCP configuration could not be updated.".to_owned())
}

pub(super) fn write_omp_config(worktree: &Path) -> Result<(), String> {
    Directory::open_worktree(worktree)
        .map_err(|_| unavailable())
        .and_then(|directory| write_config(&directory, merge_droid_server))
        .map_err(|_| "The OMP MCP configuration could not be updated.".to_owned())
}

fn write_config(
    directory: &Directory,
    merge: fn(&mut Value) -> Result<bool, String>,
) -> Result<(), String> {
    lock_directory(directory)?;
    let (mut config, snapshot) = read_config(directory)?;
    if merge(&mut config)? || snapshot.raw.is_none() {
        write_atomic(directory, &config, &snapshot)?;
    }
    Ok(())
}

/// How long to wait for another holder of the advisory lock before giving up.
const LOCK_WAIT_ATTEMPTS: u32 = 50;
const LOCK_WAIT_STEP: std::time::Duration = std::time::Duration::from_millis(5);

/// The lock lives on an open file description, which a process spawned elsewhere in this
/// program shares from its `fork` until its `exec`, even after our descriptor is closed.
/// That window is milliseconds, so a busy lock is retried briefly before it is reported.
fn lock_directory(directory: &Directory) -> Result<(), String> {
    for attempt in 0..LOCK_WAIT_ATTEMPTS {
        match directory.try_lock() {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if attempt + 1 < LOCK_WAIT_ATTEMPTS {
                    std::thread::sleep(LOCK_WAIT_STEP);
                }
            }
            Err(_) => return Err(unavailable()),
        }
    }
    Err(unavailable())
}

fn unavailable() -> String {
    "The Cursor MCP configuration could not be updated.".to_owned()
}

fn read_config(directory: &Directory) -> Result<(Value, ConfigSnapshot), String> {
    let Some((raw, permissions)) = read_raw_config(directory)? else {
        return Ok((
            json!({}),
            ConfigSnapshot {
                raw: None,
                permissions: None,
            },
        ));
    };
    let text = std::str::from_utf8(&raw).map_err(|_| unavailable())?;
    let value: Value = serde_json::from_str(text).map_err(|_| unavailable())?;
    if !value.is_object() {
        return Err(unavailable());
    }
    Ok((
        value,
        ConfigSnapshot {
            raw: Some(raw),
            permissions: Some(permissions),
        },
    ))
}

fn read_raw_config(directory: &Directory) -> Result<Option<(Vec<u8>, Permissions)>, String> {
    let Some((raw, permissions)) = directory
        .read_regular("mcp.json", MAX_CONFIG_BYTES)
        .map_err(|_| unavailable())?
    else {
        return Ok(None);
    };
    Ok(Some((raw, permissions)))
}

fn merge_cursor_server(config: &mut Value) -> Result<bool, String> {
    let root = config.as_object_mut().ok_or_else(unavailable)?;
    let servers = root
        .entry("mcpServers")
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .ok_or_else(unavailable)?;
    let legacy_removed = servers.get(LEGACY_NAME) == Some(&json!({ "command": LEGACY_STUB_NAME }))
        && servers.remove(LEGACY_NAME).is_some();
    let expected = json!({ "command": STUB_NAME });
    match servers.get(SERVER_NAME) {
        Some(existing) if existing == &expected => Ok(legacy_removed),
        // Someone else's server with the same name is never overwritten.
        Some(_) => Err(unavailable()),
        None => {
            servers.insert(SERVER_NAME.to_owned(), expected);
            Ok(true)
        }
    }
}

fn merge_droid_server(config: &mut Value) -> Result<bool, String> {
    merge_native_server(
        config,
        json!({"type":"stdio","command":STUB_NAME,"args":[]}),
    )
}

fn merge_native_cursor_server(config: &mut Value) -> Result<bool, String> {
    merge_native_server(config, json!({"command":STUB_NAME}))
}

fn merge_native_server(config: &mut Value, expected: Value) -> Result<bool, String> {
    let servers = config
        .as_object_mut()
        .ok_or_else(unavailable)?
        .entry("mcpServers")
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .ok_or_else(unavailable)?;
    match servers.get("exec-native") {
        Some(existing) if existing == &expected => Ok(false),
        Some(_) => Err(unavailable()),
        None => {
            servers.insert("exec-native".to_owned(), expected);
            Ok(true)
        }
    }
}

fn write_atomic(
    directory: &Directory,
    value: &Value,
    snapshot: &ConfigSnapshot,
) -> Result<(), String> {
    let mut encoded = serde_json::to_vec_pretty(value).map_err(|_| unavailable())?;
    encoded.push(b'\n');
    if encoded.len() as u64 > MAX_CONFIG_BYTES {
        return Err(unavailable());
    }
    let mut temporary = directory
        .create_temporary(&format!(".exec-mcp-{}", Uuid::new_v4()))
        .map_err(|_| unavailable())?;
    let result = (|| -> Result<(), String> {
        temporary
            .file
            .write_all(&encoded)
            .map_err(|_| unavailable())?;
        preserve_permissions(&temporary.file, snapshot.permissions.as_ref())?;
        temporary.file.sync_all().map_err(|_| unavailable())?;
        if !matches_snapshot(directory, snapshot)? {
            return Err(unavailable());
        }
        directory
            .replace(&temporary, "mcp.json")
            .map_err(|_| unavailable())?;
        directory.sync();
        Ok(())
    })();
    if result.is_err() {
        directory.remove(&temporary);
    }
    result
}

fn preserve_permissions(file: &File, existing: Option<&Permissions>) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        let permissions = Permissions::from_mode(
            existing.map_or(0o600, |permissions| permissions.mode() & 0o777),
        );
        file.set_permissions(permissions).map_err(|_| unavailable())
    }
    #[cfg(not(unix))]
    {
        if let Some(permissions) = existing {
            file.set_permissions(permissions.clone())
                .map_err(|_| unavailable())?;
        }
        Ok(())
    }
}

fn matches_snapshot(directory: &Directory, snapshot: &ConfigSnapshot) -> Result<bool, String> {
    let current = read_raw_config(directory)?.map(|(raw, _)| raw);
    Ok(current == snapshot.raw)
}
