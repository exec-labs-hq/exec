use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::reliability::ServiceError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OperationKind {
    CloneRepository,
    ScaffoldRepository,
    RegisterRepository,
    CreateWorktree,
    ArchiveWorktree,
    RemoveWorktree,
    InstallRuntime,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OperationState {
    Starting,
    Running,
    Cancelling,
    Succeeded,
    Failed,
    Cancelled,
    TimedOut,
}

impl OperationState {
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Succeeded | Self::Failed | Self::Cancelled | Self::TimedOut
        )
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationSnapshot {
    pub id: String,
    pub kind: OperationKind,
    pub state: OperationState,
    pub phase: String,
    pub message: String,
    pub started_at_ms: u64,
    pub last_progress_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal_error: Option<ServiceError>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<serde_json::Value>,
}

#[derive(Debug, Clone)]
pub struct OperationCancellation {
    pub(super) receiver: watch::Receiver<bool>,
}

impl OperationCancellation {
    /// A cancellation signal owned by its caller rather than by a tracked
    /// operation.
    ///
    /// Some supervised work is not a user-visible operation with a progress
    /// snapshot - a background Loop worker holding a lease, for example - but
    /// still has to be able to stop a process the moment it loses the right to
    /// keep running. Sending `true` on the returned sender, or dropping it,
    /// cancels every process started with the paired receiver.
    pub fn detached() -> (watch::Sender<bool>, Self) {
        let (sender, receiver) = watch::channel(false);
        (sender, Self { receiver })
    }

    #[cfg(test)]
    pub fn is_cancelled(&self) -> bool {
        *self.receiver.borrow()
    }

    pub async fn cancelled(&mut self) {
        if *self.receiver.borrow_and_update() {
            return;
        }
        while self.receiver.changed().await.is_ok() {
            if *self.receiver.borrow_and_update() {
                return;
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct StartedOperation {
    pub snapshot: OperationSnapshot,
    pub cancellation: OperationCancellation,
}

#[derive(Debug, Clone)]
pub struct TerminalTransition {
    pub snapshot: OperationSnapshot,
    pub committed: bool,
}

#[derive(Debug)]
pub(super) struct OperationRecord {
    pub(super) snapshot: OperationSnapshot,
    pub(super) target_key: Option<String>,
    pub(super) cancel_sender: watch::Sender<bool>,
    pub(super) terminal_at_ms: Option<u64>,
}

#[derive(Debug, Default)]
pub(super) struct Registry {
    pub(super) operations: HashMap<String, OperationRecord>,
    pub(super) active_targets: HashMap<String, String>,
}

#[derive(Debug)]
pub struct OperationManager {
    pub(super) registry: Mutex<Registry>,
    pub(super) terminal_retention: Duration,
    pub(super) max_active: usize,
    pub(super) max_retained_terminal: usize,
}
