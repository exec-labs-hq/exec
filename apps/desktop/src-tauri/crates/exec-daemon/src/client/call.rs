//! Lane A unary calls and Lane B subscribe over the live connection.

use std::sync::atomic::Ordering;
use std::sync::mpsc::RecvTimeoutError;
use std::time::Duration;

use exec_protocol::generated::UnaryOperationName;
use exec_protocol::UnaryResponse;

use crate::client::connect::write_locked;
use crate::client::{DaemonClient, DaemonClientError};
use crate::protocol_io::protocol_to_json;

/// The default budget when a caller passes no deadline. It bounds the wait so a
/// wedged daemon surfaces as an honest transport timeout, never a hang.
// A Clerk refresh may take up to 20 seconds and the bounded API request a
// further 20. Forty-five seconds leaves a small scheduling margin without
// allowing a lost daemon connection to hang a webview indefinitely.
const DEFAULT_DEADLINE: Duration = Duration::from_secs(45);
const SUBSCRIPTION_DEADLINE: Duration = Duration::from_secs(5);

impl DaemonClient {
    /// Sends one unary operation and returns its JSON result. A server failure
    /// is returned as `Operation`; a channel problem as `Transport`.
    pub fn call(
        &self,
        operation: &str,
        payload: serde_json::Value,
        idempotency_key: &str,
        deadline_ms: i64,
    ) -> Result<serde_json::Value, DaemonClientError> {
        validate_operation(operation)?;
        let correlation_id = format!(
            "{}-{}",
            self.connection_id,
            self.next_correlation.fetch_add(1, Ordering::Relaxed)
        );
        let waiter = self.pending.register(correlation_id.clone());

        let request = serde_json::json!({
            "t": "request",
            "correlation_id": correlation_id,
            "version": i64::from(exec_protocol::EXEC_PROTOCOL_VERSION),
            "deadline_ms": deadline_ms,
            "idempotency_key": idempotency_key,
            "operation": { "name": operation, "payload": payload },
        });
        if let Err(error) = write_locked(&self.writer, &request) {
            self.pending.abandon(&correlation_id);
            return Err(error);
        }

        let budget = if deadline_ms > 0 {
            Duration::from_millis(deadline_ms as u64)
        } else {
            DEFAULT_DEADLINE
        };
        match waiter.recv_timeout(budget) {
            Ok(UnaryResponse::Success(success)) => Ok(protocol_to_json(&success.result)),
            Ok(UnaryResponse::Failure(failure)) => Err(DaemonClientError::Operation(failure.error)),
            Err(RecvTimeoutError::Timeout) => {
                self.pending.abandon(&correlation_id);
                Err(DaemonClientError::transport(
                    "the local engine did not respond in time",
                ))
            }
            Err(RecvTimeoutError::Disconnected) => Err(DaemonClientError::transport(
                "the local engine connection closed",
            )),
        }
    }

    /// Confirms the event binding for this connection. Owner events already flow
    /// to the reader; this makes the subscription explicit and resumable.
    pub fn subscribe(&self, subscription_id: &str) -> Result<(), DaemonClientError> {
        self.subscribe_from(subscription_id, None)
    }

    pub(crate) fn subscribe_from(
        &self,
        subscription_id: &str,
        cursor: Option<&str>,
    ) -> Result<(), DaemonClientError> {
        let waiter = self.subscriptions.register(subscription_id.to_owned());
        let mut frame = serde_json::json!({
            "t": "subscribe",
            "subscription_id": subscription_id,
        });
        if let Some(cursor) = cursor {
            frame["cursor"] = serde_json::Value::String(cursor.to_owned());
        }
        self.confirm_subscription(subscription_id, waiter, &frame)
    }

    #[cfg(feature = "remote-test-harness")]
    pub(crate) fn resume_from(
        &self,
        subscription_id: &str,
        cursor: Option<&str>,
    ) -> Result<(), DaemonClientError> {
        let waiter = self.subscriptions.register(subscription_id.to_owned());
        let frame = match cursor {
            Some(cursor) => serde_json::json!({
                "t": "resume",
                "subscription_id": subscription_id,
                "cursor": cursor,
            }),
            None => serde_json::json!({
                "t": "subscribe",
                "subscription_id": subscription_id,
            }),
        };
        self.confirm_subscription(subscription_id, waiter, &frame)
    }

    fn confirm_subscription(
        &self,
        subscription_id: &str,
        waiter: std::sync::mpsc::Receiver<()>,
        frame: &serde_json::Value,
    ) -> Result<(), DaemonClientError> {
        if let Err(error) = write_locked(&self.writer, frame) {
            self.subscriptions.abandon(subscription_id);
            return Err(error);
        }
        match waiter.recv_timeout(SUBSCRIPTION_DEADLINE) {
            Ok(()) => Ok(()),
            Err(RecvTimeoutError::Timeout) => {
                self.subscriptions.abandon(subscription_id);
                Err(DaemonClientError::transport(
                    "the local engine did not confirm the event subscription in time",
                ))
            }
            Err(RecvTimeoutError::Disconnected) => Err(DaemonClientError::transport(
                "the local engine connection closed",
            )),
        }
    }
}

/// Rejects an unknown unary name before it reaches the wire, so a typo surfaces
/// at the call site instead of hanging until the deadline.
fn validate_operation(operation: &str) -> Result<(), DaemonClientError> {
    serde_json::from_value::<UnaryOperationName>(serde_json::Value::String(operation.to_owned()))
        .map(|_| ())
        .map_err(|_| DaemonClientError::transport(format!("unknown operation '{operation}'")))
}
