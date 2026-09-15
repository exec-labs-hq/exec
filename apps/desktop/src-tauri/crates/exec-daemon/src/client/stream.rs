//! Lane B terminal-operation calls over an authenticated daemon connection.

use std::sync::atomic::Ordering;
use std::sync::mpsc::RecvTimeoutError;
use std::time::Duration;

use exec_protocol::generated::StreamOperationName;

use crate::client::connect::write_locked;
use crate::client::{DaemonClient, DaemonClientError};

const DEFAULT_DEADLINE: Duration = Duration::from_secs(45);

impl DaemonClient {
    /// Sends one finite Lane B operation and waits for its terminal result.
    ///
    /// PTY output itself remains in the owner-scoped event receiver. The
    /// terminal result only confirms whether the requested state transition
    /// was admitted by the daemon.
    pub fn stream_call(
        &self,
        operation: &str,
        payload: serde_json::Value,
    ) -> Result<serde_json::Value, DaemonClientError> {
        validate_operation(operation)?;
        let request_id = format!(
            "stream-{}-{}",
            self.connection_id,
            self.next_correlation.fetch_add(1, Ordering::Relaxed)
        );
        let waiter = self.stream_pending.register(request_id.clone());
        let request = serde_json::json!({
            "t": "stream_request",
            "request_id": request_id,
            "operation": operation,
            "payload": payload,
        });
        if let Err(error) = write_locked(&self.writer, &request) {
            self.stream_pending.abandon(&request_id);
            return Err(error);
        }

        match waiter.recv_timeout(DEFAULT_DEADLINE) {
            Ok(Ok(result)) => Ok(result),
            Ok(Err(error)) => Err(DaemonClientError::Operation(error)),
            Err(RecvTimeoutError::Timeout) => {
                let _ = self.cancel_stream(&request_id);
                self.stream_pending.abandon(&request_id);
                Err(DaemonClientError::transport(
                    "the local engine did not respond in time",
                ))
            }
            Err(RecvTimeoutError::Disconnected) => Err(DaemonClientError::transport(
                "the local engine connection closed",
            )),
        }
    }

    /// Requests cancellation of an in-flight Lane B operation. The matching
    /// `stream_call` receives the terminal cancellation result when it wins.
    pub fn cancel_stream(&self, request_id: &str) -> Result<(), DaemonClientError> {
        write_locked(
            &self.writer,
            &serde_json::json!({ "t": "cancel", "request_id": request_id }),
        )
    }
}

fn validate_operation(operation: &str) -> Result<(), DaemonClientError> {
    serde_json::from_value::<StreamOperationName>(serde_json::Value::String(operation.to_owned()))
        .map(|_| ())
        .map_err(|_| {
            DaemonClientError::transport(format!("unknown stream operation '{operation}'"))
        })
}

#[cfg(test)]
mod tests {
    use super::validate_operation;

    #[test]
    fn accepts_only_generated_lane_b_operations() {
        assert!(validate_operation("pty_create").is_ok());
        assert!(validate_operation("harness_session_create").is_ok());
        assert!(validate_operation("orchestration_list_active").is_err());
    }
}
