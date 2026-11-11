//! Native voice accounting captures identity once and never substitutes a new account.
use super::{engine_unavailable, terminal_error, DaemonSupervisor};
use exec_daemon::client::DaemonClientError;
use exec_daemon::wire::WirePrincipal;
use exec_domain::reliability::ServiceError;
use std::sync::Arc;

impl DaemonSupervisor {
    pub(crate) fn voice_record_owner(&self) -> Option<WirePrincipal> {
        let (user_id, organization_id, organization_role) = self.auth.verified_principal_parts()?;
        Some(WirePrincipal {
            user_id,
            organization_id,
            organization_role,
            user: None,
        })
    }
    pub(crate) fn record_voice(
        self: &Arc<Self>,
        owner: WirePrincipal,
        payload: serde_json::Value,
    ) -> Result<serde_json::Value, ServiceError> {
        let client = self.connected_client()?;
        match client.record_voice(owner, payload) {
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
