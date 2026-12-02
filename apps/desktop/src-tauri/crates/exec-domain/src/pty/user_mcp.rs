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
    builtin: Option<BuiltinTools>,
}
struct BuiltinTools {
    grants: Arc<TerminalToolGrants>,
    epoch: u64,
    command: Option<PathBuf>,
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
            builtin: None,
        }
    }

    /// Native admission is separate from the account/process lifetime of already started tools.
    pub fn with_builtin_tools(
        mut self,
        grants: Arc<TerminalToolGrants>,
        account_epoch: u64,
        command: Option<PathBuf>,
        valid: impl Fn() -> bool + Send + Sync + 'static,
    ) -> Self {
        self.builtin = Some(BuiltinTools {
            grants,
            epoch: account_epoch,
            command,
            valid: Arc::new(valid),
        });
        self
    }
    pub(crate) fn apply(
        &self,
        mut launch: PtyLaunch,
        store: &Store,
        user: &str,
        thread: &str,
        terminal: &str,
        agent: &str,
    ) -> Result<PtyLaunch, ServiceError> {
        if matches!(launch, PtyLaunch::Shell) {
            return Ok(launch);
        }
        if !agent.starts_with("terminal:curated:") {
            if let Some(stub) = self
                .builtin
                .as_ref()
                .and_then(|b| b.command.as_ref())
                .filter(|path| usable_command(path))
            {
                launch = launch.with_mcp_stub(stub.clone());
            }
            return Ok(launch);
        }
        if self.builtin.is_none() && agent != "terminal:curated:copilot" {
            return Ok(launch);
        }
        self.authorize(store, user, thread, terminal)?;
        if let Some(BuiltinTools {
            grants,
            epoch,
            command,
            valid,
        }) = &self.builtin
        {
            let stub = command
                .as_ref()
                .filter(|path| usable_command(path))
                .ok_or_else(|| {
                    pty_error(
                        "terminal_tools_unavailable",
                        "Exec tools are unavailable. Restart Exec, then open a new terminal.",
                        false,
                    )
                })?;
            let owned = store
                .active_repository_thread(user, thread)
                .map_err(|_| ServiceError::internal())?
                .ok_or_else(unavailable)?;
            let workspace = validate_thread_worktree(user, thread, None, store)?;
            let scope = TerminalToolScope {
                user_id: user.into(),
                account_epoch: *epoch,
                thread_id: thread.into(),
                terminal_id: terminal.into(),
                project_id: owned.repository_id.ok_or_else(unavailable)?,
                workspace_path: workspace.to_string_lossy().into_owned(),
                harness_id: match agent.trim_start_matches("terminal:curated:") {
                    "antigravity" => "antigravity_cli",
                    other => other,
                }
                .into(),
                capability_id: String::new(),
                expires_at_ms: 0,
            };
            launch = super::native_mcp_launch::configure(
                launch,
                agent.trim_start_matches("terminal:curated:"),
                &workspace,
                stub,
            )?
            .with_mcp_stub(stub.clone());
            let (token, mut grant) = grants.issue(scope, valid.clone())?;
            #[cfg(unix)]
            if agent == "terminal:curated:prime_agent" {
                if let PtyLaunch::Agent { program, .. } = &launch {
                    let prime =
                        super::prime_mcp::prepare(program, stub).map_err(|_| unavailable())?;
                    grant.attach_prime(prime);
                }
            }
            self.authorize(store, user, thread, terminal)?;
            // Prime filters MCP child environments; other vendors are authenticated by socket
            // peer/parent process identity so their unrelated servers never receive a bearer token.
            launch = launch.with_tool_grant(
                (agent == "terminal:curated:prime_agent").then_some(token),
                grant,
            );
        }
        if agent != "terminal:curated:copilot" {
            return Ok(launch);
        }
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
fn usable_command(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.is_absolute()
            && std::fs::metadata(path).is_ok_and(|metadata| {
                metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
            })
    }
    #[cfg(not(unix))]
    {
        path.is_absolute() && path.is_file()
    }
}
pub(super) fn unavailable() -> ServiceError {
    pty_error("terminal_tools_unavailable", "Your connected tools could not be opened securely. Open a new terminal in Exec and try again.", false)
}
#[cfg(test)]
#[path = "user_mcp_tests.rs"]
mod tests;
