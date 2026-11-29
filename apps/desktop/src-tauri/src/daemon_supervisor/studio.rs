//! Native-only worktree authority. A read may reconnect once within the same eight-second budget.
use super::{engine_unavailable, incompatible_engine, terminal_error, DaemonSupervisor};
use exec_daemon::client::DaemonClientError;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

impl DaemonSupervisor {
    /// `conversation_id` is a tool call's own conversation: a swarm worker racing in an
    /// isolated worktree is granted that worktree, and never the chat's.
    pub(crate) fn authorize_studio_worktree(
        self: &std::sync::Arc<Self>,
        thread_id: String,
        conversation_id: Option<String>,
        allow_read_only: bool,
    ) -> Result<Value, ServiceError> {
        // Only an opening or reading caller may be handed a view-only grant; the flag is omitted
        // otherwise, so every other caller behaves exactly as before.
        let mut payload = json!({"thread_id":thread_id,"conversation_id":conversation_id});
        if allow_read_only {
            payload["allow_read_only"] = Value::Bool(true);
        }
        read::authority_read_with(
            Duration::from_secs(8),
            |wait| self.studio_authority_once("authorize_studio_worktree", payload.clone(), wait),
            |deadline| self.wait_for_authority_connection(deadline),
        )
    }

    /// Canonical 12.4: the daemon resolves principal, account and targets from the retained call;
    /// this payload carries only the call id and the exact targets the call already named.
    pub(crate) fn authorize_studio_mcp(
        self: &std::sync::Arc<Self>,
        call_id: String,
        canvas: Option<String>,
        worktree: Option<String>,
        run_id: Option<String>,
        draft: bool,
    ) -> Result<Value, ServiceError> {
        let mut payload =
            json!({"call_id":call_id,"canvas":canvas,"worktree":worktree,"run_id":run_id});
        if draft {
            payload["draft"] = Value::Bool(true);
        }
        self.studio_authority("authorize_studio_mcp", payload)
    }

    pub(crate) fn retain_mcp_work(
        self: &std::sync::Arc<Self>,
        call_id: String,
    ) -> Result<Value, ServiceError> {
        self.studio_authority("retain_mcp_work", json!({"call_id":call_id}))
    }
    pub(crate) fn finish_mcp_work(
        self: &std::sync::Arc<Self>,
        receipt_id: String,
    ) -> Result<Value, ServiceError> {
        self.studio_authority("finish_mcp_work", json!({"receipt_id":receipt_id}))
    }

    pub(crate) fn authorize_mcp_tool(
        self: &std::sync::Arc<Self>,
        call_id: String,
    ) -> Result<Value, ServiceError> {
        self.studio_authority("authorize_mcp_tool", json!({"call_id":call_id}))
    }

    pub(crate) fn authorize_studio_worktrees(
        self: &std::sync::Arc<Self>,
        call_id: String,
    ) -> Result<Value, ServiceError> {
        self.studio_authority("authorize_studio_worktrees", json!({"call_id":call_id}))
    }

    fn studio_authority(
        self: &std::sync::Arc<Self>,
        operation: &str,
        payload: Value,
    ) -> Result<Value, ServiceError> {
        self.studio_authority_once(operation, payload, Duration::from_secs(5))
    }

    fn studio_authority_once(
        self: &std::sync::Arc<Self>,
        operation: &str,
        payload: Value,
        wait: Duration,
    ) -> Result<Value, ServiceError> {
        let Some(client) = self.client() else {
            tracing::warn!(target: "workspace-open", code = "connection_missing", "workspace authority reconnect requested");
            self.reconnect_in_background();
            return Err(engine_unavailable());
        };
        match client.call(
            operation,
            payload,
            "studio-authority",
            wait.as_millis() as i64,
        ) {
            Ok(value) => Ok(value),
            Err(DaemonClientError::Operation(error)) => terminal_error(error),
            Err(DaemonClientError::Timeout) => Err(super::routing::operation_timeout()),
            Err(DaemonClientError::Transport(_)) => {
                tracing::warn!(target: "workspace-open", code = "connection_lost", "workspace authority reconnect requested");
                if let Some(retired) = read::take_failed_client(&self.client, &client) {
                    retired.close();
                }
                self.reconnect_in_background();
                Err(engine_unavailable())
            }
        }
    }
    // Called only on the blocking worker that already owns the finite authority lookup.
    fn wait_for_authority_connection(&self, deadline: Instant) -> Result<(), ServiceError> {
        loop {
            if self.client().is_some() {
                return Ok(());
            }
            if self.health().0 == "incompatible" {
                return Err(incompatible_engine());
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(engine_unavailable());
            }
            std::thread::sleep(remaining.min(Duration::from_millis(25)));
        }
    }
}

mod read;
