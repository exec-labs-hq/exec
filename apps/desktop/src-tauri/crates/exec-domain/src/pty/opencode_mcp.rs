//! An additive supported OpenCode layer; user configuration text stays untouched.
use super::browser_mcp_fs::Directory;
use serde_json::{json, Value};
use std::io::Write;
use std::path::Path;
use std::time::Duration;

const FILES: [&str; 2] = ["opencode.json", "opencode.jsonc"];
const MAX_BYTES: u64 = 1_048_576;

pub(super) fn prepare(workspace: &Path, stub: &Path, disabled: Option<&str>) -> Result<(), String> {
    if disabled.is_some_and(|value| value == "1" || value.eq_ignore_ascii_case("true")) {
        return Err("OpenCode project configuration is disabled. Enable project configuration before opening Exec tools in this terminal.".into());
    }
    let root = Directory::open_worktree(workspace).map_err(|_| unavailable())?;
    let directory = root.child(".opencode", true).map_err(|_| unavailable())?;
    for attempt in 0..50 {
        match directory.try_lock() {
            Ok(()) => break,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock && attempt < 49 => {
                std::thread::sleep(Duration::from_millis(5))
            }
            Err(_) => return Err(unavailable()),
        }
    }
    let expected = json!({"type":"local","command":[stub],"enabled":true});
    let mut absent = None;
    for name in FILES {
        match directory.read_regular(name, MAX_BYTES) {
            Ok(Some((raw, _))) => {
                // Only reuse our exact public descriptor. Foreign JSONC, macros and comments
                // belong to OpenCode's parser and are never parsed and rewritten here.
                if is_own_descriptor(&raw, &expected) {
                    return Ok(());
                }
            }
            Ok(None) => {
                absent.get_or_insert(name);
            }
            Err(_) => {} // A foreign symlink/nonregular/oversize slot is never followed or replaced.
        }
    }
    let destination = absent.ok_or_else(unavailable)?;
    let name = format!("exec-native-{}", uuid::Uuid::new_v4().simple());
    let mut bytes =
        serde_json::to_vec_pretty(&json!({"mcp":{name:expected}})).map_err(|_| unavailable())?;
    bytes.push(b'\n');
    let mut temporary = directory
        .create_temporary(&format!(".exec-mcp-{}", uuid::Uuid::new_v4()))
        .map_err(|_| unavailable())?;
    let result = (|| {
        temporary
            .file
            .write_all(&bytes)
            .map_err(|_| unavailable())?;
        temporary.file.sync_all().map_err(|_| unavailable())?;
        if directory
            .read_regular(destination, MAX_BYTES)
            .map_err(|_| unavailable())?
            .is_some()
        {
            return Err(unavailable());
        }
        directory
            .replace(&temporary, destination)
            .map_err(|_| unavailable())?;
        directory.sync();
        Ok(())
    })();
    if result.is_err() {
        directory.remove(&temporary);
    }
    result
}
fn is_own_descriptor(raw: &[u8], expected: &Value) -> bool {
    let Ok(Value::Object(root)) = serde_json::from_slice::<Value>(raw) else {
        return false;
    };
    if root.len() != 1 {
        return false;
    }
    let Some(servers) = root.get("mcp").and_then(Value::as_object) else {
        return false;
    };
    servers.len() == 1
        && servers.iter().all(|(name, server)| {
            name.strip_prefix("exec-native-")
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
                && server == expected
        })
}
fn unavailable() -> String {
    "OpenCode needs a free .opencode/opencode.json or .opencode/opencode.jsonc configuration file for Exec tools.".into()
}
#[cfg(all(test, unix))]
#[path = "opencode_mcp_tests.rs"]
mod tests;
