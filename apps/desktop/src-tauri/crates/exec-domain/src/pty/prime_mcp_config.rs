//! Register the supported Prime JSON descriptor without invoking a global CLI writer.
use super::super::browser_mcp_fs::Directory;
use serde_json::{json, Value};
use std::{fs::Permissions, io::Write, path::Path, time::Duration};

const MAX_BYTES: u64 = 1_048_576;

pub(super) fn ensure(root: &Path, expected: &Value) -> Result<(), String> {
    let directory = open_or_create_root(root)?;
    lock(&directory)?;
    let snapshot = directory
        .read_regular("settings.json", MAX_BYTES)
        .map_err(|_| unavailable())?;
    let raw = snapshot.as_ref().map(|(bytes, _)| bytes.as_slice());
    let mut value: Value = match raw {
        Some(bytes) => serde_json::from_slice(bytes).map_err(|_| unavailable())?,
        None => json!({}),
    };
    let object = value.as_object_mut().ok_or_else(unavailable)?;
    let servers = object.entry("mcpServers").or_insert_with(|| json!({}));
    // Prime reads null as unconfigured but its own mcp add command refuses it.
    if servers.is_null() {
        *servers = json!({});
    }
    let servers = servers.as_object_mut().ok_or_else(unavailable)?;
    if let Some(entry) = servers.get("exec-native") {
        return if exact(entry, expected) {
            Ok(())
        } else {
            Err(unavailable())
        };
    }
    servers.insert("exec-native".into(), expected.clone());
    let mut encoded = serde_json::to_vec_pretty(&value).map_err(|_| unavailable())?;
    encoded.push(b'\n');
    if encoded.len() as u64 > MAX_BYTES {
        return Err(unavailable());
    }
    write_atomic(
        &directory,
        &encoded,
        raw,
        snapshot.as_ref().map(|(_, mode)| mode),
    )
}

/// Retain existing profile behavior. Only an absent root needs bounded,
/// descriptor-relative creation; no component in that new route follows a link.
fn open_or_create_root(root: &Path) -> Result<Directory, String> {
    match Directory::open_worktree(root) {
        Ok(directory) => return Ok(directory),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(unavailable()),
    }
    if !root.is_absolute()
        || root.as_os_str().len() > 4096
        || root
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err(unavailable());
    }
    let mut ancestor = root.to_path_buf();
    let mut missing = Vec::new();
    loop {
        match std::fs::symlink_metadata(&ancestor) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => break,
            Ok(_) => return Err(unavailable()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if missing.len() == 64 {
                    return Err(unavailable());
                }
                missing.push(ancestor.file_name().ok_or_else(unavailable)?.to_owned());
                if !ancestor.pop() {
                    return Err(unavailable());
                }
            }
            Err(_) => return Err(unavailable()),
        }
    }
    // Pin each existing component too, so an ancestor containing a symlink
    // cannot redirect the later mkdir/openat operations to another directory.
    let mut directory = Directory::open_worktree(Path::new("/")).map_err(|_| unavailable())?;
    for component in ancestor.components() {
        if let std::path::Component::Normal(name) = component {
            directory = directory
                .child(name.to_str().ok_or_else(unavailable)?, false)
                .map_err(|_| unavailable())?;
        }
    }
    for name in missing.iter().rev() {
        directory = directory
            .child(name.to_str().ok_or_else(unavailable)?, true)
            .map_err(|_| unavailable())?;
    }
    Ok(directory)
}

pub(super) fn registration(root: &Path, expected: &Value) -> Result<bool, String> {
    let directory = Directory::open_worktree(root).map_err(|_| unavailable())?;
    let Some((bytes, _)) = directory
        .read_regular("settings.json", MAX_BYTES)
        .map_err(|_| unavailable())?
    else {
        return Ok(false);
    };
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
    let root = value.as_object().ok_or_else(unavailable)?;
    let servers = match root.get("mcpServers") {
        None | Some(Value::Null) => return Ok(false),
        Some(Value::Object(servers)) => servers,
        _ => return Err(unavailable()),
    };
    match servers.get("exec-native") {
        Some(entry) if exact(entry, expected) => Ok(true),
        Some(_) => Err(unavailable()),
        None => Ok(false),
    }
}
fn exact(entry: &Value, expected: &Value) -> bool {
    let mut entry = entry.clone();
    if entry.get("args") == Some(&json!([])) {
        if let Some(object) = entry.as_object_mut() {
            object.remove("args");
        }
    }
    &entry == expected
}

pub(super) fn write_atomic(
    directory: &Directory,
    bytes: &[u8],
    snapshot: Option<&[u8]>,
    mode: Option<&Permissions>,
) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(unavailable());
    }
    let mut temporary = directory
        .create_temporary(&format!(".exec-prime-mcp-{}", uuid::Uuid::new_v4()))
        .map_err(|_| unavailable())?;
    let result = (|| {
        temporary.file.write_all(bytes).map_err(|_| unavailable())?;
        temporary
            .file
            .set_permissions(Permissions::from_mode(
                mode.map_or(0o600, |mode| mode.mode() & 0o777),
            ))
            .map_err(|_| unavailable())?;
        temporary.file.sync_all().map_err(|_| unavailable())?;
        let current = directory
            .read_regular("settings.json", MAX_BYTES)
            .map_err(|_| unavailable())?;
        if current.as_ref().map(|(raw, _)| raw.as_slice()) != snapshot
            || current.as_ref().map(|(_, mode)| mode.mode()) != mode.map(PermissionsExt::mode)
        {
            return Err(unavailable());
        }
        directory
            .replace(&temporary, "settings.json")
            .map_err(|_| unavailable())?;
        directory.sync();
        Ok(())
    })();
    if result.is_err() {
        directory.remove(&temporary);
    }
    result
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
fn unavailable() -> String {
    "Prime Agent's Exec tools could not be configured securely.".into()
}
