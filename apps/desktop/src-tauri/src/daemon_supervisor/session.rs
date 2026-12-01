//! Durable native account publication and replay to the current daemon channel.
use exec_daemon::wire::WirePrincipal;
use exec_domain::reliability::ServiceError;

use super::{engine_unavailable, DaemonSupervisor};

pub(super) struct PublishedSession {
    pub(super) epoch: u64,
    pub(super) principal: Option<WirePrincipal>,
}

impl PublishedSession {
    pub(super) fn new(principal: Option<WirePrincipal>) -> Self {
        // A restored identity starts at epoch 1, so the first account switch is
        // epoch 2 and a stale (1, A) republish can never satisfy `epoch >= 2`.
        Self {
            epoch: u64::from(principal.is_some()),
            principal,
        }
    }

    fn publish_with(
        &mut self,
        principal: Option<WirePrincipal>,
        persist: impl FnOnce(Option<&str>) -> Result<(), ServiceError>,
        deliver: impl FnOnce(u64, Option<WirePrincipal>) -> Option<Result<(), ServiceError>>,
    ) -> Result<(), ServiceError> {
        let next_epoch =
            if self.principal.as_ref().map(identity) != principal.as_ref().map(identity) {
                self.epoch.checked_add(1).ok_or_else(engine_unavailable)?
            } else {
                self.epoch
            };
        if let Err(error) = persist(principal.as_ref().map(|value| value.user_id.as_str())) {
            // Local logout must never replay the previous account, even when
            // durable revocation fails and the caller needs to retry it.
            if principal.is_none() {
                self.epoch = next_epoch;
                self.principal = None;
                let _ = deliver(self.epoch, None);
            }
            return Err(error);
        }
        self.epoch = next_epoch;
        self.principal = principal.clone();
        // A disconnected channel is replayed on reconnect; durable auth is already valid.
        let _ = deliver(self.epoch, principal);
        Ok(())
    }
}

impl DaemonSupervisor {
    pub(crate) fn publish_principal(
        &self,
        principal: Option<WirePrincipal>,
    ) -> Result<(), ServiceError> {
        let result = self
            .session
            .lock()
            .map_err(|_| engine_unavailable())?
            .publish_with(
                principal,
                |user_id| {
                    exec_daemon::accounts::publish_native_account(&self.data_root, user_id)
                        .map_err(|_| engine_unavailable())
                },
                |epoch, principal| {
                    self.client().map(|client| {
                        client.update_session(epoch, principal).map_err(|_| {
                            self.clear_client();
                            engine_unavailable()
                        })
                    })
                },
            );
        if result.is_err() {
            self.clear_client();
        }
        result
    }

    pub(crate) fn publish_oss_memory(
        self: &std::sync::Arc<Self>,
        openrouter_configured: bool,
    ) -> Result<(), ServiceError> {
        let send_result = {
            let _session = self.session.lock().map_err(|_| engine_unavailable())?;
            self.client().map(|client| {
                client
                    .update_oss_memory(openrouter_configured)
                    .map_err(|_| engine_unavailable())
            })
        };
        if let Some(Err(error)) = send_result {
            self.clear_client();
            self.reconnect_in_background();
            return Err(error);
        }
        Ok(())
    }

    pub(super) fn invoke_with_session_replay(
        self: &std::sync::Arc<Self>,
        client: &exec_daemon::client::DaemonClient,
        operation: &str,
        payload: serde_json::Value,
        idempotency_key: &str,
        deadline_ms: i64,
    ) -> Result<serde_json::Value, ServiceError> {
        let outcome = call_client_with_session_replay(
            client,
            operation,
            payload,
            idempotency_key,
            deadline_ms,
            |client| {
                // The lock is held across the write so a concurrent publish can
                // never be followed by an older (epoch, principal) snapshot.
                let Ok(session) = self.session.lock() else {
                    return false;
                };
                session.principal.clone().is_some_and(|principal| {
                    client
                        .update_session(session.epoch, Some(principal))
                        .is_ok()
                })
            },
        );
        match outcome {
            Ok(value) => Ok(value),
            Err(exec_daemon::client::DaemonClientError::Operation(error)) => {
                let result = super::terminal_error(error);
                if let Err(failure) = &result {
                    tracing::warn!(target: "daemon-supervisor", operation, code = %failure.code, "engine operation failed");
                }
                result
            }
            Err(exec_daemon::client::DaemonClientError::Timeout) => {
                Err(super::routing::operation_timeout())
            }
            Err(exec_daemon::client::DaemonClientError::Transport(_)) => {
                self.clear_client();
                self.reconnect_in_background();
                Err(engine_unavailable())
            }
        }
    }
}

/// True only for the daemon's own pre-execution gate (`signed_out`). Other
/// `Unauthorized` errors can come from a cloud 401 after work has started.
pub(super) fn is_local_signed_out(error: &exec_protocol::TerminalError) -> bool {
    error.code == exec_protocol::TerminalErrorCode::Unauthorized
        && serde_json::to_value(error)
            .ok()
            .and_then(|value| {
                value
                    .pointer("/detail/service_error/code")
                    .and_then(|code| code.as_str().map(str::to_owned))
            })
            .as_deref()
            == Some("signed_out")
}

/// Calls once, and after a local `signed_out` republishes the session through
/// `republish` and retries once with the same idempotency key.
pub(super) fn call_client_with_session_replay(
    client: &exec_daemon::client::DaemonClient,
    operation: &str,
    payload: serde_json::Value,
    idempotency_key: &str,
    deadline_ms: i64,
    republish: impl FnOnce(&exec_daemon::client::DaemonClient) -> bool,
) -> Result<serde_json::Value, exec_daemon::client::DaemonClientError> {
    let outcome = client.call(operation, payload.clone(), idempotency_key, deadline_ms);
    if matches!(
        &outcome,
        Err(exec_daemon::client::DaemonClientError::Operation(err)) if is_local_signed_out(err)
    ) && republish(client)
    {
        return client.call(operation, payload, idempotency_key, deadline_ms);
    }
    outcome
}
fn identity(principal: &WirePrincipal) -> &str {
    &principal.user_id
}

#[cfg(test)]
mod tests;
