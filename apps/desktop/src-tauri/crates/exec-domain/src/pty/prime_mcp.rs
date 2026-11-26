//! Prime 0.10 uses a private daemon per native terminal and filtered MCP child env.
#![cfg(unix)]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::json;
#[cfg(test)]
use serde_json::Value;
use tempfile::TempDir;

use crate::common::login_env::login_environment;

#[cfg(test)]
const MAX_BYTES: u64 = 1_048_576;
#[path = "prime_mcp_shutdown.rs"]
mod shutdown;
#[cfg(test)]
use shutdown::shutdown_private;

#[path = "prime_mcp_config.rs"]
mod config;
#[cfg(test)]
use config::registration;

const ROOT_ENV: &str = "PRIME_AGENT_CODING_AGENT_DIR";

pub(super) struct PrimeMcp {
    directory: Option<TempDir>,
    socket: PathBuf,
    closing: shutdown::OwnedProcesses,
}

impl PrimeMcp {
    pub(super) fn close_confirmed(&mut self) -> Result<(), ()> {
        shutdown::close_private(&self.socket, &mut self.closing, Duration::from_secs(3))
    }

    pub(super) fn socket_path(&self) -> &Path {
        &self.socket
    }
}

impl Drop for PrimeMcp {
    fn drop(&mut self) {
        if shutdown::close_private(&self.socket, &mut self.closing, Duration::from_secs(3)).is_err()
        {
            // Keep a possibly-live daemon's endpoint reachable for recovery.
            if let Some(directory) = self.directory.take() {
                let _ = directory.keep();
            }
            tracing::warn!(target: "execd", "agent tools: Prime Agent session cleanup could not be confirmed.");
        }
    }
}

pub(super) fn prepare(program: &Path, stub: &Path) -> Result<PrimeMcp, String> {
    let login = login_environment();
    let mut environment: BTreeMap<String, String> = login
        .child_variables()
        .map(|(key, value)| (key.to_owned(), value.to_owned()))
        .collect();
    environment.insert(
        "PATH".into(),
        login.child_path().to_string_lossy().into_owned(),
    );
    prepare_with_environment(program, stub, &environment)
}

fn prepare_with_environment(
    program: &Path,
    stub: &Path,
    environment: &BTreeMap<String, String>,
) -> Result<PrimeMcp, String> {
    if !program.is_absolute() || !stub.is_absolute() {
        return Err(unavailable());
    }
    let root = environment
        .get(ROOT_ENV)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            environment
                .get("HOME")
                .map(|home| Path::new(home).join(".prime/agent"))
        })
        .ok_or_else(unavailable)?;
    if !root.is_absolute() || root.as_os_str().len() > 4096 {
        return Err(unavailable());
    }
    let stub_text = stub.to_str().ok_or_else(unavailable)?;
    let expected = json!({"type":"stdio","command":stub_text,"env":{
        "EXEC_MCP_TOKEN":{"env":"EXEC_MCP_TOKEN"},
        "EXEC_MCP_SOCKET":{"env":"EXEC_MCP_SOCKET"}}});
    config::ensure(&root, &expected)?;
    if !config::registration(&root, &expected)? {
        return Err(unavailable());
    }
    let directory = tempfile::Builder::new()
        .prefix("exec-prime-")
        .tempdir_in("/tmp")
        .map_err(|_| unavailable())?;
    let socket = directory.path().join("daemon.sock");
    if socket.as_os_str().len() > 100 {
        return Err(unavailable());
    }
    Ok(PrimeMcp {
        directory: Some(directory),
        socket,
        closing: shutdown::OwnedProcesses::default(),
    })
}

fn unavailable() -> String {
    "Prime Agent's Exec tools could not be configured securely.".to_owned()
}

#[cfg(test)]
#[path = "prime_mcp_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "prime_mcp_close_tests.rs"]
mod close_tests;
