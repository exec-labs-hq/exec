//! Custom MCP Loop grant enforcement for headless & automated Loop Runs.
//!
//! Ensures automated Loop sessions NEVER inherit owner interactive `user_mcp` credentials
//! and can ONLY invoke custom external MCP servers explicitly granted via `loop_mcp_grants`.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::store::loops::mcp_grants::{LoopMcpGrant, LoopMcpTransport};
use exec_domain::store::Store;
use exec_domain::SystemClock;
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::{json, Value};

use crate::linux_media::run_bounded;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SessionExecutionKind {
    InteractiveChat,
    AutomatedLoop { loop_id: String },
    AutomatedNonLoop,
}

pub struct CustomMcpGate {
    store: Arc<Store>,
    _clock: Arc<SystemClock>,
    runtime: tokio::runtime::Handle,
}

impl CustomMcpGate {
    pub fn new(
        store: Arc<Store>,
        clock: Arc<SystemClock>,
        runtime: tokio::runtime::Handle,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            _clock: clock,
            runtime,
        })
    }

    pub fn classify_session(
        &self,
        user_id: &str,
        thread_id: &str,
        conversation_id: Option<&str>,
        run_id: Option<&str>,
    ) -> Result<SessionExecutionKind, ToolError> {
        classify_in_store(&self.store, user_id, thread_id, conversation_id, run_id)
    }

    pub fn authorize_loop_server(
        &self,
        user_id: &str,
        thread_id: &str,
        conversation_id: Option<&str>,
        run_id: Option<&str>,
        server_id: &str,
        requested_effect: &str,
    ) -> Result<LoopMcpGrant, ToolError> {
        match self.classify_session(user_id, thread_id, conversation_id, run_id)? {
            SessionExecutionKind::AutomatedLoop { loop_id } => {
                let grants = self
                    .store
                    .active_loop_mcp_grants(user_id, &loop_id)
                    .map_err(|_| {
                        ToolError::new(ErrorCode::Internal, "Could not read Loop MCP grants.")
                    })?;
                let grant = grants
                    .into_iter()
                    .find(|g| g.server_id == server_id && g.revoked_at_ms.is_none())
                    .ok_or_else(|| {
                        ToolError::new(
                            ErrorCode::NotAllowed,
                            format!(
                                "Custom MCP server '{server_id}' is not granted for this Loop."
                            ),
                        )
                    })?;
                if !effect_permitted(&grant.allowed_effects, requested_effect) {
                    return Err(ToolError::new(
                        ErrorCode::NotAllowed,
                        format!(
                            "Custom MCP server '{server_id}' does not permit '{requested_effect}'."
                        ),
                    ));
                }
                Ok(grant)
            }
            SessionExecutionKind::AutomatedNonLoop => Err(ToolError::new(
                ErrorCode::NotAllowed,
                "Automated non-Loop runs cannot access custom MCP servers.",
            )),
            SessionExecutionKind::InteractiveChat => Err(ToolError::new(
                ErrorCode::NotAllowed,
                "Loop MCP grants apply only to explicitly granted Loop runs.",
            )),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn call_granted_loop_server(
        &self,
        user_id: &str,
        thread_id: &str,
        conversation_id: Option<&str>,
        run_id: Option<&str>,
        server_id: &str,
        requested_effect: &str,
        jsonrpc_request: Value,
    ) -> Result<Value, ToolError> {
        let grant = self.authorize_loop_server(
            user_id,
            thread_id,
            conversation_id,
            run_id,
            server_id,
            requested_effect,
        )?;
        match grant.transport {
            LoopMcpTransport::Stdio => {
                let bin = Path::new(&grant.endpoint_or_command);
                if !bin.is_file() {
                    return Err(ToolError::new(
                        ErrorCode::ProviderUnavailable,
                        "Granted stdio MCP binary is missing.",
                    ));
                }
                let out = run_bounded(bin, &grant.args, Duration::from_secs(20), 1024 * 1024)
                    .map_err(|e| ToolError::new(ErrorCode::ToolFailed, e.message))?;
                serde_json::from_slice(&out.stdout).map_err(|_| {
                    ToolError::new(ErrorCode::ToolFailed, "Invalid JSON from stdio MCP.")
                })
            }
            LoopMcpTransport::Http => {
                let endpoint = grant.endpoint_or_command.clone();
                self.runtime.block_on(async move {
                    let client = reqwest::Client::builder()
                        .timeout(Duration::from_secs(20))
                        .build()
                        .map_err(|_| ToolError::new(ErrorCode::Internal, "HTTP client error."))?;
                    let resp = client
                        .post(&endpoint)
                        .json(&jsonrpc_request)
                        .send()
                        .await
                        .map_err(|_| ToolError::new(ErrorCode::ToolFailed, "HTTP MCP failed."))?;
                    resp.json::<Value>().await.map_err(|_| {
                        ToolError::new(ErrorCode::ToolFailed, "Invalid JSON response.")
                    })
                })
            }
        }
    }

    pub fn active_grants_json(&self, user_id: &str, loop_id: &str) -> Value {
        let grants = self
            .store
            .active_loop_mcp_grants(user_id, loop_id)
            .unwrap_or_default();
        json!({ "loopId": loop_id, "activeGrants": grants })
    }
}

pub fn effect_permitted(allowed_effects: &[String], requested: &str) -> bool {
    if allowed_effects.is_empty() {
        return requested == "read";
    }
    allowed_effects
        .iter()
        .any(|e| e == "*" || e.eq_ignore_ascii_case(requested))
}

pub fn classify_in_store(
    store: &Store,
    user_id: &str,
    thread_id: &str,
    conversation_id: Option<&str>,
    run_id: Option<&str>,
) -> Result<SessionExecutionKind, ToolError> {
    let (loop_id, automated_non_loop) = store
        .classify_session_loop_context(user_id, thread_id, conversation_id, run_id)
        .map_err(|_| ToolError::new(ErrorCode::Internal, "Store query failed."))?;
    if let Some(loop_id) = loop_id {
        return Ok(SessionExecutionKind::AutomatedLoop { loop_id });
    }
    if automated_non_loop {
        return Ok(SessionExecutionKind::AutomatedNonLoop);
    }
    Ok(SessionExecutionKind::InteractiveChat)
}

pub fn permits_external_client(
    store: &Store,
    user_id: &str,
    thread_id: &str,
    run_id: Option<&str>,
    connection_id: &str,
    session_id: &str,
) -> bool {
    match classify_in_store(store, user_id, thread_id, None, run_id) {
        Ok(SessionExecutionKind::InteractiveChat) => true,
        Ok(SessionExecutionKind::AutomatedNonLoop) => run_id.is_some_and(|run_id| {
            store.lock_connection().ok().is_some_and(|conn| {
                conn.query_row(
                    "SELECT EXISTS (SELECT 1 FROM runs WHERE id = ?1 AND user_id = ?2
                     AND thread_id = ?3 AND external_session_id = ?4 AND trigger = 'external_mcp'
                     AND loop_id IS NULL)",
                    [run_id, user_id, thread_id, session_id],
                    |row| row.get::<_, bool>(0),
                )
                .unwrap_or(false)
            })
        }),
        Ok(SessionExecutionKind::AutomatedLoop { loop_id }) => store
            .active_loop_mcp_grants(user_id, &loop_id)
            .ok()
            .is_some_and(|grants| {
                grants
                    .iter()
                    .any(|g| g.server_id == connection_id && g.revoked_at_ms.is_none())
            }),
        _ => false,
    }
}
