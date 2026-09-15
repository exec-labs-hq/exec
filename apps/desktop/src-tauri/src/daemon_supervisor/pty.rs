//! PTY commands forwarded over the daemon's finite-operation stream lane.
//!
//! Terminal bytes remain owner-scoped daemon events. This adapter only waits
//! for the terminal acknowledgement of a requested PTY state transition.

use std::sync::Arc;

use exec_daemon::client::DaemonClientError;
use exec_domain::reliability::ServiceError;
use exec_protocol::generated::StreamOperationName;
use tauri::ipc::{Invoke, InvokeBody, InvokeError};
use tauri::{Manager, Wry};

use super::{engine_unavailable, terminal_error, DaemonSupervisor};

pub(crate) fn handles_pty_stream(name: &str) -> bool {
    serde_json::from_value::<StreamOperationName>(serde_json::Value::String(name.to_owned()))
        .is_ok()
        && name.starts_with("pty_")
}

pub(crate) fn route_pty_stream_invoke(invoke: Invoke<Wry>) -> bool {
    let command = invoke.message.command().to_owned();
    if !handles_pty_stream(&command) {
        return false;
    }
    let payload = match invoke.message.payload() {
        InvokeBody::Json(payload) => payload.clone(),
        InvokeBody::Raw(_) => {
            invoke.resolver.reject(ServiceError::new(
                "invalid_request",
                "The request payload could not be read.",
                false,
            ));
            return true;
        }
    };
    let webview = invoke.message.webview();
    let Some(supervisor) = webview.app_handle().try_state::<Arc<DaemonSupervisor>>() else {
        invoke.resolver.reject(engine_unavailable());
        return true;
    };
    let supervisor = supervisor.inner().clone();
    invoke.resolver.respond_async(async move {
        tauri::async_runtime::spawn_blocking(move || stream_call(&supervisor, command, payload))
            .await
            .map_err(|_| InvokeError::from(engine_unavailable()))?
            .map_err(InvokeError::from)
    });
    true
}

fn stream_call(
    supervisor: &Arc<DaemonSupervisor>,
    operation: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let Some(client) = supervisor.client() else {
        supervisor.reconnect_in_background();
        return Err(engine_unavailable());
    };
    match client.stream_call(&operation, payload) {
        Ok(value) => Ok(value),
        Err(DaemonClientError::Operation(error)) => terminal_error(error),
        Err(DaemonClientError::Transport(_)) => {
            supervisor.clear_client();
            supervisor.reconnect_in_background();
            Err(engine_unavailable())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::handles_pty_stream;

    #[test]
    fn routes_only_generated_pty_stream_operations() {
        assert!(handles_pty_stream("pty_create"));
        assert!(handles_pty_stream("pty_write_agent_prompt"));
        assert!(!handles_pty_stream("harness_session_create"));
        assert!(!handles_pty_stream("orchestration_list_active"));
    }
}
