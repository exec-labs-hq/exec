//! Command-only project MCP entries; existing connections and resume data stay intact.
use super::browser_mcp_fs::Directory;
use serde_json::{json, Value};
use std::{fs::Permissions, io::Write, path::Path, time::Duration};

const MAX_BYTES: u64 = 1_048_576;
const SERVER: &str = "exec-native";
type Snapshot = Option<(Vec<u8>, Permissions)>;

pub(super) fn prepare(workspace: &Path, harness: &str, stub: &Path) -> Result<(), String> {
    let (folder, file, toml) = match harness {
        "antigravity" | "antigravity_cli" => (".agents", "mcp_config.json", false),
        "kimi_code" => (".kimi-code", "mcp.json", false),
        "grok_build" => (".grok", "config.toml", true),
        _ => return Err(unavailable()),
    };
    let stub = stub
        .to_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(unavailable)?;
    if !workspace.is_absolute() || !Path::new(stub).is_absolute() || stub.len() > 4096 {
        return Err(unavailable());
    }
    let root = Directory::open_worktree(workspace).map_err(|_| unavailable())?;
    let directory = root.child(folder, true).map_err(|_| unavailable())?;
    lock(&directory)?;
    let snapshot = directory
        .read_regular(file, MAX_BYTES)
        .map_err(|_| unavailable())?;
    let raw = snapshot.as_ref().map(|(bytes, _)| bytes.as_slice());
    // Kimi's loader treats JavaScript-trimmed empty files as an empty server map.
    let raw = raw.filter(|bytes| harness != "kimi_code" || !kimi_empty(bytes));
    let encoded = if toml {
        merge_toml(raw, stub)?
    } else {
        merge_json(raw, stub)?
    };
    if let Some(encoded) = encoded {
        write_atomic(&directory, file, encoded.as_bytes(), &snapshot)?;
    }
    Ok(())
}

fn kimi_empty(bytes: &[u8]) -> bool {
    std::str::from_utf8(bytes).is_ok_and(|text| {
        text.chars().all(|c| {
            matches!(c,
                '\u{9}'..='\u{d}' | '\u{20}' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' |
                '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
            )
        })
    })
}

fn merge_json(raw: Option<&[u8]>, stub: &str) -> Result<Option<String>, String> {
    let mut config: Value = raw
        .map(serde_json::from_slice)
        .transpose()
        .map_err(|_| unavailable())?
        .unwrap_or_else(|| json!({}));
    let servers = config
        .as_object_mut()
        .ok_or_else(unavailable)?
        .entry("mcpServers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(unavailable)?;
    let expected = json!({"command":stub,"args":[]});
    match servers.get(SERVER) {
        Some(existing) if existing == &expected => return Ok(None),
        Some(_) => return Err(unavailable()),
        None => {
            servers.insert(SERVER.into(), expected);
        }
    }
    serde_json::to_string_pretty(&config)
        .map(|text| Some(format!("{text}\n")))
        .map_err(|_| unavailable())
}

fn merge_toml(raw: Option<&[u8]>, stub: &str) -> Result<Option<String>, String> {
    use toml_edit::{value, Array, Document, Item, Table};
    let text = std::str::from_utf8(raw.unwrap_or_default()).map_err(|_| unavailable())?;
    let mut config: Document = text.parse().map_err(|_| unavailable())?;
    if !config.contains_key("mcp_servers") {
        config.insert("mcp_servers", Item::Table(Table::new()));
    }
    let servers = config
        .get_mut("mcp_servers")
        .and_then(Item::as_table_like_mut)
        .ok_or_else(unavailable)?;
    if let Some(existing) = servers.get(SERVER) {
        let table = existing.as_table_like().ok_or_else(unavailable)?;
        if table.len() == 2
            && table.get("command").and_then(Item::as_str) == Some(stub)
            && table
                .get("args")
                .and_then(Item::as_array)
                .is_some_and(Array::is_empty)
        {
            return Ok(None);
        }
        return Err(unavailable());
    }
    let mut entry = Table::new();
    entry.insert("command", value(stub));
    entry.insert("args", value(Array::new()));
    servers.insert(SERVER, Item::Table(entry));
    Ok(Some(config.to_string()))
}

fn lock(directory: &Directory) -> Result<(), String> {
    for attempt in 0..50 {
        match directory.try_lock() {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if attempt < 49 {
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
            Err(_) => return Err(unavailable()),
        }
    }
    Err(unavailable())
}

fn matches_snapshot(
    directory: &Directory,
    file: &str,
    expected: &Snapshot,
) -> Result<bool, String> {
    let current = directory
        .read_regular(file, MAX_BYTES)
        .map_err(|_| unavailable())?;
    let bytes = |value: &Snapshot| value.as_ref().map(|(raw, _)| raw.clone());
    let mode = |value: &Snapshot| {
        value
            .as_ref()
            .map(|(_, permissions)| permission_bits(permissions))
    };
    Ok(bytes(&current) == bytes(expected) && mode(&current) == mode(expected))
}

fn write_atomic(
    directory: &Directory,
    file: &str,
    bytes: &[u8],
    snapshot: &Snapshot,
) -> Result<(), String> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err(unavailable());
    }
    let mut temporary = directory
        .create_temporary(&format!(".exec-mcp-{}", uuid::Uuid::new_v4()))
        .map_err(|_| unavailable())?;
    let result = (|| {
        temporary.file.write_all(bytes).map_err(|_| unavailable())?;
        if let Some((_, mode)) = snapshot {
            let mut mode = mode.clone();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                mode = Permissions::from_mode(mode.mode() & 0o777);
            }
            temporary
                .file
                .set_permissions(mode)
                .map_err(|_| unavailable())?;
        }
        temporary.file.sync_all().map_err(|_| unavailable())?;
        if !matches_snapshot(directory, file, snapshot)? {
            return Err(unavailable());
        }
        directory
            .replace(&temporary, file)
            .map_err(|_| unavailable())?;
        directory.sync();
        Ok(())
    })();
    if result.is_err() {
        directory.remove(&temporary);
    }
    result
}

#[cfg(unix)]
fn permission_bits(permissions: &Permissions) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    permissions.mode()
}
#[cfg(not(unix))]
fn permission_bits(permissions: &Permissions) -> bool {
    permissions.readonly()
}

fn unavailable() -> String {
    "Your agent's Exec tools could not be configured securely.".into()
}

#[cfg(all(test, unix))]
#[path = "legacy_native_mcp_tests.rs"]
mod tests;
