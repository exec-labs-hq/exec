//! Bounded operation capabilities. Cancellation fences work before cleanup ownership ends.
mod operation;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde::Serialize;
use serde_json::Value;

use crate::studio::host::errors;

const TTL: Duration = Duration::from_secs(600);
type Events = Arc<dyn Fn(&Operation, Status) + Send + Sync>;
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Import,
    ExportPng,
    ExportFig,
    DuplicateCanvas,
    /// Short-lived Copy/Paste owner; never announced to the UI and discarded when it settles.
    Clipboard,
}
#[derive(Clone, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub(crate) enum Status {
    Pending,
    Completed { result: Value },
    Cancelled,
    Failed { error: Failure },
}
#[derive(Clone, Serialize)]
pub(crate) struct Failure {
    code: String,
    message: String,
    retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<Value>,
}
impl From<ServiceError> for Failure {
    fn from(error: ServiceError) -> Self {
        Self {
            code: error.code,
            message: error.message,
            retryable: error.retryable,
            details: None,
        }
    }
}
impl Failure {
    pub(crate) fn with_details(error: ServiceError, details: Option<Value>) -> Self {
        Self {
            code: error.code,
            message: error.message,
            retryable: error.retryable,
            details,
        }
    }
}
struct ResultState {
    status: Status,
    at: Instant,
}
pub(crate) struct Operation {
    pub(crate) grant: crate::studio::authority::Grant,
    pub(crate) token: String,
    pub(crate) project_id: String,
    pub(crate) client_id: Option<String>,
    pub(crate) epoch: u64,
    pub(crate) account_epoch: u64,
    pub(crate) kind: Kind,
    cancelled: AtomicBool,
    cancellation: tokio::sync::Notify,
    dialog: AtomicBool,
    work_owned: AtomicBool,
    retained_work: AtomicUsize,
    state: Mutex<ResultState>,
    events: Events,
}
pub(crate) struct Registry {
    entries: Mutex<HashMap<String, Arc<Operation>>>,
    events: Events,
}

/// Move into the actual worker or settlement owner, never just its timed waiter.
pub(crate) struct WorkOwner {
    operation: Arc<Operation>,
}

impl Drop for WorkOwner {
    fn drop(&mut self) {
        self.operation.retained_work.fetch_sub(1, Ordering::AcqRel);
    }
}

impl Registry {
    pub(crate) fn new(events: Events) -> Arc<Self> {
        Arc::new(Self {
            entries: Mutex::new(HashMap::new()),
            events,
        })
    }

    pub(crate) fn start(
        &self,
        project_id: String,
        client_id: Option<String>,
        grant: &crate::studio::authority::Grant,
        kind: Kind,
        dialog: bool,
    ) -> Result<Arc<Operation>, ServiceError> {
        self.expire();
        let mut entries = self.entries.lock().map_err(|_| errors::unavailable())?;
        if entries.len() >= 64
            || entries
                .values()
                .filter(|entry| entry.owns_capacity())
                .count()
                >= 16
            || (dialog
                && entries
                    .values()
                    .any(|entry| entry.dialog.load(Ordering::Acquire)))
        {
            return Err(errors::busy());
        }
        let operation = Arc::new(Operation {
            token: uuid::Uuid::new_v4().to_string(),
            project_id,
            client_id,
            grant: grant.clone(),
            epoch: grant.local_epoch,
            account_epoch: grant.account_epoch,
            kind,
            cancelled: AtomicBool::new(false),
            cancellation: tokio::sync::Notify::new(),
            dialog: AtomicBool::new(dialog),
            work_owned: AtomicBool::new(true),
            retained_work: AtomicUsize::new(0),
            state: Mutex::new(ResultState {
                status: Status::Pending,
                at: Instant::now(),
            }),
            events: self.events.clone(),
        });
        entries.insert(operation.token.clone(), operation.clone());
        Ok(operation)
    }

    pub(crate) fn get(&self, token: &str, epoch: u64) -> Result<Arc<Operation>, ServiceError> {
        self.expire();
        self.entries
            .lock()
            .map_err(|_| errors::unavailable())?
            .get(token)
            .filter(|entry| entry.epoch == epoch)
            .cloned()
            .ok_or_else(not_found)
    }

    /// A settled operation nobody will query leaves the table at once instead of after the TTL.
    pub(crate) fn discard(&self, token: &str) {
        if let Ok(mut entries) = self.entries.lock() {
            if entries
                .get(token)
                .is_some_and(|entry| !entry.owns_capacity())
            {
                entries.remove(token);
            }
        }
    }

    pub(crate) fn cancel_project(&self, project_id: &str, client_id: Option<&str>) {
        let operations = self
            .entries
            .lock()
            .map(|entries| {
                entries
                    .values()
                    .filter(|operation| {
                        operation.project_id == project_id
                            && client_id.is_none_or(|id| operation.client_id.as_deref() == Some(id))
                    })
                    .cloned()
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for operation in operations {
            operation.cancel();
        }
    }

    pub(crate) fn fence(&self) {
        let operations = self
            .entries
            .lock()
            .map(|entries| entries.values().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        for operation in operations {
            operation.cancel();
        }
    }

    fn expire(&self) {
        let mut expired = Vec::new();
        if let Ok(mut entries) = self.entries.lock() {
            entries.retain(|_, operation| {
                let Ok(state) = operation.state.lock() else {
                    return true;
                };
                if state.at.elapsed() <= TTL {
                    return true;
                }
                if matches!(state.status, Status::Pending) {
                    expired.push(operation.clone());
                    return true;
                }
                operation.owns_capacity()
            });
        }
        for operation in expired {
            operation.cancelled.store(true, Ordering::Release);
            operation.cancellation.notify_waiters();
            operation.publish(Status::Failed {
                error: errors::timeout().into(),
            });
        }
    }
}

fn not_found() -> ServiceError {
    ServiceError::new(
        "not_found",
        "This file operation is no longer available.",
        false,
    )
}
