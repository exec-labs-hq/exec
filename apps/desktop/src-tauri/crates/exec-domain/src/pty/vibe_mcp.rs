//! Source-qualified Vibe config: MCP entries union by name across config layers.
//! Primary contracts: mistralai/mistral-vibe, vibe/core/config/vibe_schema.py
//! (`WithUnionMerge(merge_key="name")`), models.py (`command: str | list[str]`),
//! and layers/environment.py (`VIBE_`). Live Vibe execution remains unverified and was excluded by the user.
use std::path::Path;

use serde_json::{json, Value};

const MAX_BYTES: usize = 1_048_576;

pub(super) fn environment(stub: &Path, existing: Option<&str>) -> Result<String, String> {
    configuration(
        stub,
        existing,
        std::env::var("EXEC_MCP_SOCKET").ok().as_deref(),
    )
}

/// A fresh name preserves entries from user, trusted project and environment
/// layers. The command is an argv array: Vibe shlex-splits string commands.
fn configuration(
    stub: &Path,
    current: Option<&str>,
    socket: Option<&str>,
) -> Result<String, String> {
    let command = stub
        .to_str()
        .filter(|_| stub.is_absolute())
        .ok_or_else(unavailable)?;
    if command.len() > 4096 {
        return Err(unavailable());
    }
    let mut servers: Vec<Value> = match current.filter(|value| !value.is_empty()) {
        Some(value) if value.len() <= MAX_BYTES => {
            serde_json::from_str(value).map_err(|_| unavailable())?
        }
        Some(_) => return Err(unavailable()),
        None => vec![],
    };
    if servers
        .iter()
        .any(|entry| !entry.get("name").is_some_and(Value::is_string))
    {
        return Err(unavailable());
    }
    let name = (0..4)
        .find_map(|_| {
            let candidate = format!("exec_native_{}", uuid::Uuid::new_v4().simple());
            servers
                .iter()
                .all(|entry| entry["name"] != candidate)
                .then_some(candidate)
        })
        .ok_or_else(unavailable)?;
    let mut native = json!({"name":name,"transport":"stdio","command":[command],"args":[]});
    if let Some(socket) = socket {
        if !Path::new(socket).is_absolute() || socket.len() > 4096 {
            return Err(unavailable());
        }
        native["env"] = json!({"EXEC_MCP_SOCKET":socket});
    }
    servers.push(native);
    let encoded = serde_json::to_string(&servers).map_err(|_| unavailable())?;
    if encoded.len() > MAX_BYTES {
        return Err(unavailable());
    }
    Ok(encoded)
}

fn unavailable() -> String {
    "Mistral Vibe's Exec tools could not be configured securely.".to_owned()
}

#[cfg(test)]
#[path = "vibe_mcp_tests.rs"]
mod tests;
