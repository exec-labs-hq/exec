//! Native-only Canvas stream operations over the daemon's stream lane (contracts 12.4.2).
//!
//! These four operations are NOT `harness_session_*`-prefixed, so `handles_harness_stream` never
//! forwards them generically from a webview: only the Canvas commands call them, after their own
//! native authority checks. The DTOs are the exec-domain structs; none can carry a token.

use std::sync::Arc;

use exec_daemon::client::DaemonClientError;
use exec_domain::harness_host::runtime::operations::canvas::{
    StudioCanvasHarnessClose, StudioCanvasHarnessCreate, StudioCanvasHarnessReady,
    StudioCanvasHarnessRespond, StudioCanvasHarnessSend,
};
use exec_domain::reliability::ServiceError;
use serde::Serialize;
use serde_json::Value;

use super::{engine_unavailable, terminal_error, DaemonSupervisor};

impl DaemonSupervisor {
    pub(crate) fn studio_canvas_harness_create(
        self: &Arc<Self>,
        args: &StudioCanvasHarnessCreate,
    ) -> Result<StudioCanvasHarnessReady, ServiceError> {
        let value = self.canvas_call("studio_canvas_harness_create", args)?;
        serde_json::from_value(value).map_err(|_| {
            ServiceError::new(
                "harness_response_invalid",
                "The coding agent returned an invalid response.",
                true,
            )
        })
    }

    pub(crate) fn studio_canvas_harness_send(
        self: &Arc<Self>,
        args: &StudioCanvasHarnessSend,
    ) -> Result<Value, ServiceError> {
        self.canvas_call("studio_canvas_harness_send", args)
    }

    pub(crate) fn studio_canvas_harness_respond(
        self: &Arc<Self>,
        args: &StudioCanvasHarnessRespond,
    ) -> Result<Value, ServiceError> {
        self.canvas_call("studio_canvas_harness_respond", args)
    }

    pub(crate) fn studio_canvas_harness_close(
        self: &Arc<Self>,
        args: &StudioCanvasHarnessClose,
    ) -> Result<Value, ServiceError> {
        self.canvas_call("studio_canvas_harness_close", args)
    }

    /// One finite stream request. A transport loss clears the client exactly like every other stream
    /// call, and surfaces as `engine_unavailable`, which Canvas treats as UNCERTAIN, never as refusal.
    fn canvas_call<T: Serialize>(
        self: &Arc<Self>,
        operation: &str,
        args: &T,
    ) -> Result<Value, ServiceError> {
        let payload = serde_json::to_value(args).map_err(|_| ServiceError::internal())?;
        let Some(client) = self.client() else {
            self.reconnect_in_background();
            return Err(engine_unavailable());
        };
        match client.stream_call(operation, payload) {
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
