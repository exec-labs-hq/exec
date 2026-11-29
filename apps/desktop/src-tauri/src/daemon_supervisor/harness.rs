//! Harness Host commands forwarded over the daemon's stream lane.

use std::sync::Arc;

use exec_daemon::client::DaemonClientError;
use exec_domain::reliability::ServiceError;
use exec_protocol::generated::StreamOperationName;
use tauri::ipc::{Invoke, InvokeBody, InvokeError};
use tauri::{Manager, Wry};

use super::{engine_unavailable, terminal_error, DaemonSupervisor};

pub(crate) fn handles_harness_stream(name: &str) -> bool {
    serde_json::from_value::<StreamOperationName>(serde_json::Value::String(name.to_owned()))
        .is_ok()
        && (name.starts_with("harness_session_") || name.starts_with("document_harness_session_"))
}

pub(crate) fn route_harness_stream_invoke(invoke: Invoke<Wry>) -> bool {
    let command = invoke.message.command().to_owned();
    if !handles_harness_stream(&command) {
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
    let app = invoke.message.webview().app_handle().clone();
    let Some(supervisor) = app.try_state::<Arc<DaemonSupervisor>>() else {
        invoke.resolver.reject(engine_unavailable());
        return true;
    };
    let supervisor = supervisor.inner().clone();
    invoke.resolver.respond_async(async move {
        tauri::async_runtime::spawn_blocking(move || {
            crate::ssh_hosts::route_stream_or_local(&app, &supervisor, command, payload)
        })
        .await
        .map_err(|_| InvokeError::from(engine_unavailable()))?
        .map_err(InvokeError::from)
    });
    true
}

impl DaemonSupervisor {
    pub(crate) fn stream_call(
        self: &Arc<Self>,
        operation: String,
        payload: serde_json::Value,
    ) -> Result<serde_json::Value, ServiceError> {
        let client = self.connected_client()?;
        match client.stream_call(&operation, payload) {
            Ok(value) => Ok(value),
            Err(DaemonClientError::Operation(error)) => terminal_error(error),
            Err(DaemonClientError::Timeout) => Err(super::routing::operation_timeout()),
            Err(DaemonClientError::Transport(_)) => {
                self.clear_client();
                self.reconnect_in_background();
                Err(engine_unavailable())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::handles_harness_stream;

    #[test]
    fn routes_only_generated_harness_stream_operations() {
        assert!(handles_harness_stream("harness_session_create"));
        assert!(handles_harness_stream("document_harness_session_close"));
        assert!(!handles_harness_stream("plan_harness_session_send"));
        for name in [
            "studio_canvas_harness_create",
            "studio_canvas_harness_send",
            "studio_canvas_harness_respond",
            "studio_canvas_harness_close",
            "canvas_harness_session_create",
            "canvas_harness_session_send",
            "canvas_harness_session_respond",
            "canvas_harness_session_close",
        ] {
            assert!(
                !handles_harness_stream(name),
                "{name} is native-only and never generically forwarded"
            );
            assert!(!crate::daemon_supervisor::handles_core_unary(name));
        }
        assert!(!handles_harness_stream("harness_inventory"));
        assert!(!handles_harness_stream("pty_create"));
    }
}
