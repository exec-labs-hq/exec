//! Session-only user tools for a native person's curated Copilot terminal.
use super::*;
use crate::harness_host::runtime::{user_mcp, HarnessSecrets};
use crate::store::Store;
use serde::Deserialize;
use std::collections::BTreeMap;

/// Native caller/account authority; never serialized or retained by resume tickets.
pub struct TerminalUserMcp {
    secrets: Arc<dyn HarnessSecrets>,
    valid: Arc<dyn Fn() -> bool + Send + Sync>,
}
impl TerminalUserMcp {
    pub fn new(
        secrets: Arc<dyn HarnessSecrets>,
        valid: impl Fn() -> bool + Send + Sync + 'static,
    ) -> Self {
        Self {
            secrets,
            valid: Arc::new(valid),
        }
    }
    pub(crate) fn apply(
        &self,
        launch: PtyLaunch,
        store: &Store,
        user: &str,
        thread: &str,
        terminal: &str,
        agent: &str,
    ) -> Result<PtyLaunch, ServiceError> {
        if agent != "terminal:curated:copilot" || matches!(launch, PtyLaunch::Shell) {
            return Ok(launch);
        }
        self.authorize(store, user, thread, terminal)?;
        let config = user_mcp::terminal_config(self.secrets.as_ref(), user, agent)?;
        self.authorize(store, user, thread, terminal)?;
        let Some(config) = config else {
            return Ok(launch);
        };
        let overlay = overlay(&config)?;
        self.authorize(store, user, thread, terminal)?;
        Ok(launch.with_user_mcp(overlay))
    }
    fn authorize(
        &self,
        store: &Store,
        user: &str,
        thread: &str,
        terminal: &str,
    ) -> Result<(), ServiceError> {
        if !(self.valid)() {
            return Err(unavailable());
        }
        let owner: bool = store.lock_connection().map_err(|_| ServiceError::internal())?.query_row(
            "SELECT EXISTS(SELECT 1 FROM threads AS t WHERE t.id=?1 AND t.user_id=?2
             AND t.deleted_at IS NULL AND t.state='active' AND t.loop_id IS NULL
             AND NOT EXISTS(SELECT 1 FROM orchestration_worker_attempts AS a
               JOIN orchestration_workers AS w ON w.id=a.worker_id JOIN runs AS r ON r.id=w.run_id
               WHERE a.terminal_slot_id=?3 AND (w.parent_worker_id IS NOT NULL OR r.trigger<>'chat')))",
            [thread,user,terminal], |row| row.get(0)).map_err(|_| ServiceError::internal())?;
        if !owner {
            return Err(unavailable());
        }
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum Server {
    #[serde(rename = "stdio")]
    Local {
        name: String,
        command: String,
        args: Vec<String>,
        env: BTreeMap<String, String>,
    },
    #[serde(rename = "http")]
    Remote {
        name: String,
        url: String,
        headers: BTreeMap<String, String>,
    },
}
pub(super) struct Overlay {
    pub config: String,
    pub env: Vec<(String, String)>,
}
fn overlay(config: &str) -> Result<Overlay, ServiceError> {
    if config.len() > 65_536 {
        return Err(unavailable());
    }
    let servers: Vec<Server> = serde_json::from_str(config).map_err(|_| unavailable())?;
    if servers.len() > 16 {
        return Err(unavailable());
    }
    let mut values = Vec::new();
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let mut protect = |value: String| {
        let key = format!("EXEC_USER_MCP_{nonce}_{}", values.len());
        let reference = format!("${{{key}}}");
        values.push((key, value));
        reference
    };
    let mut map = serde_json::Map::new();
    for server in servers {
        let (name, value) = match server {
            Server::Local {
                name,
                command,
                args,
                env,
            } => {
                let env: BTreeMap<_, _> = env
                    .into_iter()
                    .map(|(key, value)| (key, protect(value)))
                    .collect();
                (
                    name,
                    serde_json::json!({"type":"local","command":command,"args":args,"env":env,"tools":["*"]}),
                )
            }
            Server::Remote { name, url, headers } => {
                let headers: BTreeMap<_, _> = headers
                    .into_iter()
                    .map(|(key, value)| (key, protect(value)))
                    .collect();
                (
                    name,
                    serde_json::json!({"type":"http","url":url,"headers":headers,"tools":["*"]}),
                )
            }
        };
        if map.insert(name, value).is_some() {
            return Err(unavailable());
        }
    }
    let config =
        serde_json::to_string(&serde_json::json!({"mcpServers":map})).map_err(|_| unavailable())?;
    if config.len() > 65_536 {
        return Err(unavailable());
    }
    Ok(Overlay {
        config,
        env: values,
    })
}
fn unavailable() -> ServiceError {
    pty_error("terminal_tools_unavailable", "Your connected tools could not be opened securely. Open a new terminal in Exec and try again.", false)
}
#[cfg(test)]
#[path = "user_mcp_tests.rs"]
mod tests;
