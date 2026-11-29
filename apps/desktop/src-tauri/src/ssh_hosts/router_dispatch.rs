//! Targeted unary, stream, and PTY routing plus local-only operation guards.

use std::sync::Arc;

use exec_daemon::client::{DaemonClient, DaemonClientError};
use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::catalog::StoredSshHost;
use super::qualify::{
    parse_remote_id, qualify_outbound_value, resolve_and_strip_inbound, TargetHost,
};
use super::router::{LocalBackend, SshHostRouter};
use super::router_session::ConnectionStamp;
use super::types::SshHostState;
use super::{MAX_TRACKED_PTYS, REMOTE_CALL_DEADLINE_MS};

impl LocalBackend {
    pub(super) fn unary(&self, op: String, payload: Value) -> Result<Value, ServiceError> {
        match self {
            Self::Supervisor(sup) => sup.call(op, payload),
            #[cfg(test)]
            Self::TestClient(client) => client
                .call(&op, payload, "test-local", 10_000)
                .map_err(|_| ServiceError::internal()),
        }
    }

    pub(super) fn stream(&self, op: String, payload: Value) -> Result<Value, ServiceError> {
        match self {
            Self::Supervisor(sup) => sup.stream_call(op, payload),
            #[cfg(test)]
            Self::TestClient(client) => client
                .stream_call(&op, payload)
                .map_err(|_| ServiceError::internal()),
        }
    }
}

impl SshHostRouter {
    pub fn route_unary(
        self: &Arc<Self>,
        explicit_host_id: Option<&str>,
        operation: &str,
        payload: Value,
    ) -> Result<Value, ServiceError> {
        let (target, stripped) = resolve_and_strip_inbound(explicit_host_id, &payload)?;
        if matches!(&target, TargetHost::Remote(_)) && is_local_only_operation(operation) {
            return Err(ServiceError::new(
                "unsupported_on_ssh_host",
                "This action is only available for projects stored on this Mac.",
                false,
            ));
        }
        match target {
            TargetHost::Local if explicit_host_id.is_none() && operation == "load_workspace" => {
                self.aggregate_load_workspace(payload)
            }
            TargetHost::Local if explicit_host_id.is_none() && operation == "loop_list" => {
                self.aggregate_loop_list(payload)
            }
            TargetHost::Local => self.local.unary(operation.to_owned(), stripped),
            TargetHost::Remote(host_id) => self.call_remote_unary(&host_id, operation, stripped),
        }
    }

    pub fn route_stream(
        self: &Arc<Self>,
        operation: &str,
        payload: Value,
    ) -> Result<Value, ServiceError> {
        let (mut target, stripped) = resolve_and_strip_inbound(None, &payload)?;
        if target == TargetHost::Local && operation.starts_with("pty_") {
            if let Some(raw_id) = payload.get("id").and_then(Value::as_str) {
                if let Some(user_id) = self.auth.current_user_id() {
                    if let Some(host_id) = self.lookup_tracked_pty(&user_id, raw_id) {
                        target = TargetHost::Remote(host_id);
                    }
                }
            }
        }
        match target {
            TargetHost::Local => self.local.stream(operation.to_owned(), stripped),
            TargetHost::Remote(host_id) => {
                let raw_pty_id = payload.get("id").and_then(Value::as_str).map(str::to_owned);
                self.call_remote_stream(&host_id, operation, stripped, raw_pty_id)
            }
        }
    }

    fn call_remote_unary(
        self: &Arc<Self>,
        host_id: &str,
        operation: &str,
        stripped_payload: Value,
    ) -> Result<Value, ServiceError> {
        let (user_id, _, auth_epoch) = self.require_signed_in()?;
        let (stored, client, stamp) =
            self.connected_remote_client(&user_id, host_id, auth_epoch)?;
        let idem = request_idempotency_key(&stripped_payload);
        let result = match client.call(operation, stripped_payload, &idem, REMOTE_CALL_DEADLINE_MS)
        {
            Ok(value) => Ok(qualify_outbound_value(host_id, None, &value)),
            Err(DaemonClientError::Operation(err)) => decode_terminal_error(err),
            Err(DaemonClientError::Timeout) => Err(remote_timeout()),
            Err(DaemonClientError::Transport(_)) => {
                self.with_connected(&stamp, || Ok(()))?;
                self.handle_unexpected_disconnect(&stamp);
                return Err(disconnected_error(&stored.label));
            }
        };
        self.with_connected(&stamp, || {
            let value = result?;
            if operation == "load_workspace" {
                self.cache.put_workspace(&stamp, value.clone());
            } else if operation == "loop_list" {
                if let Some(arr) = value.as_array() {
                    self.cache.put_loops(&stamp, arr.clone());
                }
            }
            Ok(value)
        })
    }

    fn call_remote_stream(
        self: &Arc<Self>,
        host_id: &str,
        operation: &str,
        stripped_payload: Value,
        raw_pty_id: Option<String>,
    ) -> Result<Value, ServiceError> {
        let (user_id, _, auth_epoch) = self.require_signed_in()?;
        let (stored, client, stamp) =
            self.connected_remote_client(&user_id, host_id, auth_epoch)?;
        let result = match client.stream_call(operation, stripped_payload) {
            Ok(value) => Ok(qualify_outbound_value(host_id, None, &value)),
            Err(DaemonClientError::Operation(err)) => decode_terminal_error(err),
            Err(DaemonClientError::Timeout) => Err(remote_timeout()),
            Err(DaemonClientError::Transport(_)) => {
                self.with_connected(&stamp, || Ok(()))?;
                self.handle_unexpected_disconnect(&stamp);
                return Err(disconnected_error(&stored.label));
            }
        };
        self.with_connected(&stamp, || {
            let value = result?;
            if let Some(pty_id) = raw_pty_id {
                if operation.starts_with("pty_create") && parse_remote_id(&pty_id).is_none() {
                    self.track_client_pty(&stamp, pty_id);
                } else if operation == "pty_close" {
                    self.untrack_client_pty(&stamp, &pty_id);
                }
            }
            Ok(value)
        })
    }

    fn connected_remote_client(
        &self,
        user_id: &str,
        host_id: &str,
        auth_epoch: u64,
    ) -> Result<(StoredSshHost, Arc<DaemonClient>, ConnectionStamp), ServiceError> {
        self.commit_for_account(user_id, auth_epoch, || {
            let stored = self.catalog.get_for_use(user_id, host_id)?;
            let Some((state, client, stamp)) = self.live_slot_for(user_id, host_id, auth_epoch)
            else {
                return Err(disconnected_error(&stored.label));
            };
            match state {
                SshHostState::RunnerRevoked => Err(ServiceError::new(
                    "runner_revoked",
                    "This SSH host's enrollment was revoked.",
                    false,
                )),
                SshHostState::FingerprintChanged => Err(ServiceError::new(
                    "fingerprint_changed",
                    "This SSH host's key changed. Re-verify it in Settings > Hosts.",
                    false,
                )),
                SshHostState::IncompatibleVersion => Err(ServiceError::new(
                    "incompatible_version",
                    "Update Exec or this SSH host's runner to continue.",
                    false,
                )),
                SshHostState::Connected => match client {
                    Some(client) => Ok((stored, client, stamp)),
                    None => Err(disconnected_error(&stored.label)),
                },
                _ => Err(disconnected_error(&stored.label)),
            }
        })
    }

    fn track_client_pty(&self, stamp: &ConnectionStamp, pty_id: String) {
        if let Ok(mut ptys) = self.pty_routes.lock() {
            if ptys.len() < MAX_TRACKED_PTYS || ptys.contains_key(&pty_id) {
                ptys.insert(pty_id, stamp.clone());
            }
        }
    }

    fn lookup_tracked_pty(&self, user_id: &str, pty_id: &str) -> Option<String> {
        let ptys = self.pty_routes.lock().ok()?;
        let stamp = ptys.get(pty_id)?;
        (stamp.user_id == user_id && stamp.auth_epoch == self.auth.transition_epoch())
            .then(|| stamp.host_id.clone())
    }

    // These PTY IDs survive a runner reconnect. Event delivery checks the live generation separately.
    pub(super) fn is_tracked_pty(&self, stamp: &ConnectionStamp, pty_id: &str) -> bool {
        self.pty_routes.lock().ok().is_some_and(|ptys| {
            ptys.get(pty_id)
                .is_some_and(|owner| owner.same_account_host(stamp))
        })
    }

    pub(super) fn untrack_client_pty(&self, stamp: &ConnectionStamp, pty_id: &str) {
        if let Ok(mut ptys) = self.pty_routes.lock() {
            if ptys
                .get(pty_id)
                .is_some_and(|owner| owner.same_account_host(stamp))
            {
                ptys.remove(pty_id);
            }
        }
    }
}

pub fn is_local_only_operation(operation: &str) -> bool {
    matches!(
        operation,
        "copy_workspace_entry"
            | "trash_workspace_entry"
            | "reveal_workspace_entry"
            | "reveal_path"
            | "open_path_external"
            | "reveal_in_finder"
            | "trash_entry"
            | "authorize_document_path"
    )
}

fn request_idempotency_key(payload: &Value) -> String {
    ["idempotencyKey", "requestId", "batchId"]
        .into_iter()
        .filter_map(|k| payload.get(k).and_then(Value::as_str))
        .find(|v| !v.is_empty() && v.len() <= 128)
        .unwrap_or("ssh-invoke")
        .to_owned()
}

fn decode_terminal_error(error: exec_protocol::TerminalError) -> Result<Value, ServiceError> {
    let parsed = serde_json::to_value(error)
        .ok()
        .and_then(|v| v.pointer("/detail/service_error").cloned())
        .and_then(|v| serde_json::from_value::<ServiceError>(v).ok())
        .unwrap_or_else(|| {
            ServiceError::new(
                "remote_operation_failed",
                "The remote SSH host refused the request.",
                false,
            )
        });
    Err(parsed)
}

pub(super) fn disconnected_error(label: &str) -> ServiceError {
    ServiceError::new(
        "host_disconnected",
        format!("{label} is offline. Reconnect to continue."),
        true,
    )
}

fn remote_timeout() -> ServiceError {
    ServiceError::new("timed_out", "The SSH host did not respond in time.", true)
}
