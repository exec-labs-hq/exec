use std::sync::MutexGuard;
use std::time::{SystemTime, UNIX_EPOCH};

use tokio::sync::watch;
use uuid::Uuid;

use crate::reliability::ServiceError;

use super::types::{OperationRecord, Registry};
use super::{
    OperationCancellation, OperationKind, OperationManager, OperationSnapshot, OperationState,
    StartedOperation, TerminalTransition,
};

impl OperationManager {
    #[cfg(test)]
    pub(super) fn with_limits(
        terminal_retention: std::time::Duration,
        max_active: usize,
        max_retained_terminal: usize,
    ) -> Self {
        Self {
            registry: std::sync::Mutex::new(Registry::default()),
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

    pub fn has_active_other_than(&self, operation_id: &str) -> Result<bool, ServiceError> {
        Ok(self.lock()?.operations.values().any(|record| {
            record.snapshot.id != operation_id && !record.snapshot.state.is_terminal()
        }))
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

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}
