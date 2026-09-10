//! Small in-memory lifecycle manager for user-owned long operations.
//!
//! This is intentionally not a durable job system. It owns cancellation,
//! target exclusivity, progress snapshots, and an exactly-once terminal state
//! only while the desktop process is alive.
//!
pub mod policy;
pub mod process;

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::watch;
use uuid::Uuid;

use crate::reliability::ServiceError;

pub const OPERATION_PROGRESS_EVENT: &str = "operation:progress";
pub const OPERATION_TERMINAL_EVENT: &str = "operation:terminal";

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
    receiver: watch::Receiver<bool>,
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
struct OperationRecord {
    snapshot: OperationSnapshot,
    target_key: Option<String>,
    cancel_sender: watch::Sender<bool>,
    terminal_at_ms: Option<u64>,
}

#[derive(Debug, Default)]
struct Registry {
    operations: HashMap<String, OperationRecord>,
    active_targets: HashMap<String, String>,
}

#[derive(Debug)]
pub struct OperationManager {
    registry: Mutex<Registry>,
    terminal_retention: Duration,
    max_active: usize,
    max_retained_terminal: usize,
}

impl Default for OperationManager {
    fn default() -> Self {
        Self {
            registry: Mutex::new(Registry::default()),
            terminal_retention: policy::TERMINAL_RETENTION,
            max_active: policy::MAX_ACTIVE_OPERATIONS,
            max_retained_terminal: policy::MAX_RETAINED_TERMINAL_OPERATIONS,
        }
    }
}

impl OperationManager {
    #[cfg(test)]
    fn with_limits(
        terminal_retention: Duration,
        max_active: usize,
        max_retained_terminal: usize,
    ) -> Self {
        Self {
            registry: Mutex::new(Registry::default()),
            terminal_retention,
            max_active,
            max_retained_terminal,
        }
    }

    pub fn start(
        &self,
        kind: OperationKind,
        target_key: Option<String>,
        phase: impl Into<String>,
        message: impl Into<String>,
    ) -> Result<StartedOperation, ServiceError> {
        let mut registry = self.lock()?;
        self.prune_locked(&mut registry);
        let active_count = registry
            .operations
            .values()
            .filter(|record| !record.snapshot.state.is_terminal())
            .count();
        if active_count >= self.max_active {
            return Err(ServiceError::new(
                "resource_busy",
                "Too many operations are already running.",
                true,
            ));
        }
        if let Some(target) = target_key.as_ref() {
            if registry.active_targets.contains_key(target) {
                return Err(ServiceError::new(
                    "conflict",
                    "Another operation is already using this repository.",
                    true,
                ));
            }
        }

        let id = Uuid::new_v4().to_string();
        let now = now_ms();
        let snapshot = OperationSnapshot {
            id: id.clone(),
            kind,
            state: OperationState::Starting,
            phase: phase.into(),
            message: message.into(),
            started_at_ms: now,
            last_progress_at_ms: now,
            percent: None,
            terminal_error: None,
            result: None,
        };
        let (cancel_sender, cancel_receiver) = watch::channel(false);
        if let Some(target) = target_key.as_ref() {
            registry.active_targets.insert(target.clone(), id.clone());
        }
        registry.operations.insert(
            id,
            OperationRecord {
                snapshot: snapshot.clone(),
                target_key,
                cancel_sender,
                terminal_at_ms: None,
            },
        );
        Ok(StartedOperation {
            snapshot,
            cancellation: OperationCancellation {
                receiver: cancel_receiver,
            },
        })
    }

    pub fn get(&self, id: &str) -> Result<Option<OperationSnapshot>, ServiceError> {
        let mut registry = self.lock()?;
        self.prune_locked(&mut registry);
        Ok(registry
            .operations
            .get(id)
            .map(|record| record.snapshot.clone()))
    }

    pub fn progress(
        &self,
        id: &str,
        phase: impl Into<String>,
        message: impl Into<String>,
        percent: Option<f32>,
    ) -> Result<OperationSnapshot, ServiceError> {
        self.update_progress(id, phase, message, percent)
    }

    pub fn request_cancel(&self, id: &str) -> Result<OperationSnapshot, ServiceError> {
        let mut registry = self.lock()?;
        let record = registry.operations.get_mut(id).ok_or_else(|| {
            ServiceError::new("not_found", "The operation is no longer available.", false)
        })?;
        if record.snapshot.state.is_terminal() {
            return Ok(record.snapshot.clone());
        }
        record.snapshot.state = OperationState::Cancelling;
        record.snapshot.phase = "cancelling".to_string();
        record.snapshot.message = "Stopping the operation…".to_string();
        record.snapshot.last_progress_at_ms = now_ms();
        let _already_cancelled = record.cancel_sender.send_replace(true);
        Ok(record.snapshot.clone())
    }

    /// Signal every active operation during application exit. Process owners
    /// observe the same token used by user cancellation; no operation is
    /// detached or persisted for background continuation.
    pub fn request_cancel_all(&self) -> Result<Vec<OperationSnapshot>, ServiceError> {
        let mut registry = self.lock()?;
        let now = now_ms();
        let mut snapshots = Vec::new();
        for record in registry.operations.values_mut() {
            if record.snapshot.state.is_terminal() {
                continue;
            }
            record.snapshot.state = OperationState::Cancelling;
            record.snapshot.phase = "cancelling".to_string();
            record.snapshot.message = "Stopping because Exec is closing…".to_string();
            record.snapshot.last_progress_at_ms = now;
            let _already_cancelled = record.cancel_sender.send_replace(true);
            snapshots.push(record.snapshot.clone());
        }
        Ok(snapshots)
    }

    pub fn finish(
        &self,
        id: &str,
        state: OperationState,
        phase: impl Into<String>,
        message: impl Into<String>,
        terminal_error: Option<ServiceError>,
        result: Option<serde_json::Value>,
    ) -> Result<TerminalTransition, ServiceError> {
        if !state.is_terminal() {
            return Err(ServiceError::new(
                "invalid_input",
                "The operation terminal state is invalid.",
                false,
            ));
        }
        let mut registry = self.lock()?;
        let (target_key, snapshot) = {
            let record = registry.operations.get_mut(id).ok_or_else(|| {
                ServiceError::new("not_found", "The operation is no longer available.", false)
            })?;
            if record.snapshot.state.is_terminal() {
                return Ok(TerminalTransition {
                    snapshot: record.snapshot.clone(),
                    committed: false,
                });
            }
            let now = now_ms();
            record.snapshot.state = state;
            record.snapshot.phase = phase.into();
            record.snapshot.message = message.into();
            record.snapshot.last_progress_at_ms = now;
            record.snapshot.terminal_error = terminal_error;
            record.snapshot.result = result;
            record.terminal_at_ms = Some(now);
            (record.target_key.clone(), record.snapshot.clone())
        };
        if let Some(target) = target_key {
            registry.active_targets.remove(&target);
        }
        self.prune_locked(&mut registry);
        Ok(TerminalTransition {
            snapshot,
            committed: true,
        })
    }

    fn update_progress(
        &self,
        id: &str,
        phase: impl Into<String>,
        message: impl Into<String>,
        percent: Option<f32>,
    ) -> Result<OperationSnapshot, ServiceError> {
        let mut registry = self.lock()?;
        let record = registry.operations.get_mut(id).ok_or_else(|| {
            ServiceError::new("not_found", "The operation is no longer available.", false)
        })?;
        if record.snapshot.state.is_terminal()
            || record.snapshot.state == OperationState::Cancelling
        {
            return Ok(record.snapshot.clone());
        }
        if record.snapshot.state == OperationState::Starting {
            record.snapshot.state = OperationState::Running;
        }
        record.snapshot.phase = phase.into();
        record.snapshot.message = message.into();
        record.snapshot.percent = percent.map(|value| value.clamp(0.0, 100.0));
        record.snapshot.last_progress_at_ms = now_ms();
        Ok(record.snapshot.clone())
    }

    fn lock(&self) -> Result<MutexGuard<'_, Registry>, ServiceError> {
        self.registry.lock().map_err(|_| ServiceError::internal())
    }

    fn prune_locked(&self, registry: &mut Registry) {
        let now = now_ms();
        let retention_ms = self
            .terminal_retention
            .as_millis()
            .min(u128::from(u64::MAX)) as u64;
        registry.operations.retain(|_, record| {
            record
                .terminal_at_ms
                .is_none_or(|terminal_at| now.saturating_sub(terminal_at) <= retention_ms)
        });

        let mut terminal = registry
            .operations
            .iter()
            .filter_map(|(id, record)| record.terminal_at_ms.map(|at| (id.clone(), at)))
            .collect::<Vec<_>>();
        terminal.sort_by_key(|(_, at)| *at);
        let excess = terminal.len().saturating_sub(self.max_retained_terminal);
        for (id, _) in terminal.into_iter().take(excess) {
            registry.operations.remove(&id);
        }
    }
}

pub fn emit_progress(app: &AppHandle, snapshot: &OperationSnapshot) -> Result<(), ServiceError> {
    app.emit(OPERATION_PROGRESS_EVENT, snapshot).map_err(|_| {
        ServiceError::new(
            "unavailable",
            "The operation status could not be delivered.",
            true,
        )
    })
}

pub fn emit_terminal(app: &AppHandle, snapshot: &OperationSnapshot) -> Result<(), ServiceError> {
    app.emit(OPERATION_TERMINAL_EVENT, snapshot).map_err(|_| {
        ServiceError::new(
            "unavailable",
            "The operation result could not be delivered.",
            true,
        )
    })
}

#[tauri::command(rename_all = "snake_case")]
pub fn cancel_operation(
    app: AppHandle,
    operations: State<'_, OperationManager>,
    operation_id: String,
) -> Result<OperationSnapshot, ServiceError> {
    let snapshot = operations.request_cancel(&operation_id)?;
    emit_progress(&app, &snapshot)?;
    Ok(snapshot)
}

#[tauri::command(rename_all = "snake_case")]
pub fn get_operation(
    operations: State<'_, OperationManager>,
    operation_id: String,
) -> Result<Option<OperationSnapshot>, ServiceError> {
    operations.get(&operation_id)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manager() -> OperationManager {
        OperationManager::with_limits(Duration::from_secs(300), 2, 10)
    }

    #[test]
    fn target_is_exclusive_until_terminal_state() {
        let manager = manager();
        let first = manager
            .start(
                OperationKind::CloneRepository,
                Some("/repository".into()),
                "starting",
                "Starting clone…",
            )
            .unwrap();
        let conflict = manager.start(
            OperationKind::RegisterRepository,
            Some("/repository".into()),
            "starting",
            "Starting registration…",
        );
        assert_eq!(conflict.unwrap_err().code, "conflict");

        manager
            .finish(
                &first.snapshot.id,
                OperationState::Succeeded,
                "complete",
                "Clone complete.",
                None,
                None,
            )
            .unwrap();
        assert!(manager
            .start(
                OperationKind::RegisterRepository,
                Some("/repository".into()),
                "starting",
                "Starting registration…",
            )
            .is_ok());
    }

    #[test]
    fn terminal_transition_commits_exactly_once() {
        let manager = manager();
        let started = manager
            .start(
                OperationKind::ScaffoldRepository,
                None,
                "starting",
                "Starting…",
            )
            .unwrap();
        let first = manager
            .finish(
                &started.snapshot.id,
                OperationState::Succeeded,
                "complete",
                "Complete.",
                None,
                None,
            )
            .unwrap();
        let late_cancel = manager
            .finish(
                &started.snapshot.id,
                OperationState::Cancelled,
                "cancelled",
                "Cancelled.",
                None,
                None,
            )
            .unwrap();
        assert!(first.committed);
        assert!(!late_cancel.committed);
        assert_eq!(late_cancel.snapshot.state, OperationState::Succeeded);
    }

    #[test]
    fn concurrent_terminal_race_has_one_winner() {
        use std::sync::{Arc, Barrier};
        use std::thread;

        let manager = Arc::new(manager());
        let started = manager
            .start(
                OperationKind::CloneRepository,
                None,
                "starting",
                "Starting…",
            )
            .unwrap();
        let barrier = Arc::new(Barrier::new(3));
        let mut joins = Vec::new();
        for state in [OperationState::Succeeded, OperationState::TimedOut] {
            let manager = manager.clone();
            let barrier = barrier.clone();
            let id = started.snapshot.id.clone();
            joins.push(thread::spawn(move || {
                barrier.wait();
                manager
                    .finish(&id, state, "terminal", "Terminal.", None, None)
                    .unwrap()
            }));
        }
        barrier.wait();
        let results = joins
            .into_iter()
            .map(|join| join.join().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(results.iter().filter(|result| result.committed).count(), 1);
        assert_eq!(results[0].snapshot.state, results[1].snapshot.state);
    }

    #[tokio::test]
    async fn cancellation_wakes_waiters_and_is_idempotent() {
        let manager = manager();
        let mut started = manager
            .start(OperationKind::CreateWorktree, None, "starting", "Starting…")
            .unwrap();
        assert!(!started.cancellation.is_cancelled());
        manager.request_cancel(&started.snapshot.id).unwrap();
        started.cancellation.cancelled().await;
        assert!(started.cancellation.is_cancelled());
        assert_eq!(
            manager.request_cancel(&started.snapshot.id).unwrap().state,
            OperationState::Cancelling
        );
    }

    #[test]
    fn progress_is_clamped_and_ignored_after_cancelling() {
        let manager = manager();
        let started = manager
            .start(OperationKind::RemoveWorktree, None, "starting", "Starting…")
            .unwrap();
        let progress = manager
            .progress(&started.snapshot.id, "git", "Removing…", Some(120.0))
            .unwrap();
        assert_eq!(progress.percent, Some(100.0));
        manager.request_cancel(&started.snapshot.id).unwrap();
        let stale = manager
            .progress(&started.snapshot.id, "git", "Late output", Some(50.0))
            .unwrap();
        assert_eq!(stale.state, OperationState::Cancelling);
        assert_eq!(stale.phase, "cancelling");
    }

    #[test]
    fn active_operation_limit_is_enforced() {
        let manager = manager();
        manager
            .start(OperationKind::CloneRepository, None, "starting", "One")
            .unwrap();
        manager
            .start(OperationKind::ScaffoldRepository, None, "starting", "Two")
            .unwrap();
        let error = manager
            .start(OperationKind::RegisterRepository, None, "starting", "Three")
            .unwrap_err();
        assert_eq!(error.code, "resource_busy");
    }
}
