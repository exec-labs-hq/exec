//! Native-only read authority. Three seconds to write plus five to wait stays within eight.
use super::{engine_unavailable, terminal_error, DaemonSupervisor};
use exec_daemon::client::DaemonClientError;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

impl DaemonSupervisor {
    pub(crate) fn authorize_studio_worktree(
        self: &std::sync::Arc<Self>,
        thread_id: String,
    ) -> Result<Value, ServiceError> {
        self.studio_authority("authorize_studio_worktree", json!({"thread_id":thread_id}))
    }

    /// Canonical 12.4: the daemon resolves principal, account and targets from the retained call;
    /// this payload carries only the call id and the exact targets the call already named.
    pub(crate) fn authorize_studio_mcp(
        self: &std::sync::Arc<Self>,
        call_id: String,
        canvas: Option<String>,
        worktree: Option<String>,
        run_id: Option<String>,
    ) -> Result<Value, ServiceError> {
        self.studio_authority(
            "authorize_studio_mcp",
            json!({"call_id":call_id,"canvas":canvas,"worktree":worktree,"run_id":run_id}),
        )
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
        let Some(client) = self.client() else {
            self.reconnect_in_background();
            return Err(engine_unavailable());
        };
        match client.call(operation, payload, "studio-authority", 5_000) {
            Ok(value) => Ok(value),
            Err(DaemonClientError::Operation(error)) => terminal_error(error),
            Err(DaemonClientError::Transport(_)) => {
                self.clear_client();
                self.reconnect_in_background();
                Err(engine_unavailable())
            }
        }
    }
}
