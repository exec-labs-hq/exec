//! Delivery boundary for user-visible operation lifecycle updates.
//!
//! The domain owns admission, cancellation, process execution, and terminal
//! semantics. A host owns delivery of snapshots to its connected clients.

use crate::reliability::ServiceError;

use super::{OperationKind, OperationState, StartedOperation};

/// Admits and publishes a bounded user-visible operation.
///
/// Implementations must preserve `OperationManager`'s exactly-once terminal
/// transition semantics. The app adapter publishes Tauri events; the daemon
/// will publish the equivalent protocol events.
pub trait Operations: Send + Sync {
    fn start(
        &self,
        kind: OperationKind,
        target: Option<String>,
        message: &str,
    ) -> Result<StartedOperation, ServiceError>;

    fn progress(&self, operation_id: &str, phase: &str, message: &str) -> Result<(), ServiceError>;

    fn finish(
        &self,
        operation_id: &str,
        state: OperationState,
        phase: &str,
        message: String,
        error: Option<ServiceError>,
        result: Option<serde_json::Value>,
    );
}

impl Operations for super::OperationManager {
    fn start(
        &self,
        kind: OperationKind,
        target: Option<String>,
        message: &str,
    ) -> Result<StartedOperation, ServiceError> {
        self.start(kind, target, "starting", message)
    }

    fn progress(&self, operation_id: &str, phase: &str, message: &str) -> Result<(), ServiceError> {
        self.progress(operation_id, phase, message, None)
            .map(|_| ())
    }

    fn finish(
        &self,
        operation_id: &str,
        state: OperationState,
        phase: &str,
        message: String,
        error: Option<ServiceError>,
        result: Option<serde_json::Value>,
    ) {
        let _ = self.finish(operation_id, state, phase, message, error, result);
    }
}
