//! Single-heavy-job registry with bounded activity history and RAII keep-awake ownership.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard};

use exec_domain::reliability::ServiceError;

use super::cancel::CancelToken;
pub use super::keep_awake::{KeepAwakeBackend, KeepAwakeCounter, KeepAwakeGuard};
use super::state::{now_ms, InvalidTransition, JobErrorCode, JobState};
use crate::studio::video::validate_job_id;

const MAX_HISTORY: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RegistryError {
    Busy,
    InvalidJobId,
    NotFound,
    InvalidTransition(InvalidTransition),
}

impl RegistryError {
    pub fn to_service_error(self) -> ServiceError {
        match self {
            Self::Busy => ServiceError::new("busy", JobErrorCode::Busy.user_message(), true),
            Self::InvalidJobId => ServiceError::new(
                "invalid_arguments",
                JobErrorCode::InvalidRequest.user_message(),
                false,
            ),
            Self::NotFound => ServiceError::new("not_found", "Export job was not found.", false),
            Self::InvalidTransition(_) => {
                ServiceError::new("internal", JobErrorCode::Internal.user_message(), false)
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JobSnapshot {
    pub job_id: String,
    pub state: JobState,
    pub pct: u8,
    pub started_at_ms: u64,
}

struct ActiveHeavyJob {
    job_id: String,
    state: JobState,
    pct: u8,
    started_at_ms: u64,
    cancel: CancelToken,
}

impl ActiveHeavyJob {
    fn snapshot(&self) -> JobSnapshot {
        JobSnapshot {
            job_id: self.job_id.clone(),
            state: self.state,
            pct: self.pct,
            started_at_ms: self.started_at_ms,
        }
    }
}

#[derive(Default)]
struct RegistryInner {
    active: Option<ActiveHeavyJob>,
    history: VecDeque<JobSnapshot>,
}

impl RegistryInner {
    fn archive(&mut self, snapshot: JobSnapshot) {
        if self.history.len() >= MAX_HISTORY {
            self.history.pop_back();
        }
        self.history.push_front(snapshot);
    }
}

pub struct JobRegistry {
    keep_awake: Arc<KeepAwakeCounter>,
    inner: Mutex<RegistryInner>,
}

pub struct HeavyJobGuard {
    registry: Arc<JobRegistry>,
    job_id: String,
    cancel: CancelToken,
    finished: bool,
    _keep_awake: KeepAwakeGuard,
}

impl JobRegistry {
    pub fn new(keep_awake: Arc<dyn KeepAwakeBackend>) -> Arc<Self> {
        Arc::new(Self {
            keep_awake: KeepAwakeCounter::new(keep_awake),
            inner: Mutex::new(RegistryInner::default()),
        })
    }

    fn lock_inner(&self) -> MutexGuard<'_, RegistryInner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn acquire_keep_awake(&self) -> KeepAwakeGuard {
        self.keep_awake.acquire()
    }

    pub fn keep_awake_count(&self) -> usize {
        self.keep_awake.active_count()
    }

    pub fn start_heavy(
        self: &Arc<Self>,
        job_id: impl Into<String>,
    ) -> Result<HeavyJobGuard, RegistryError> {
        let job_id = job_id.into();
        if !validate_job_id(&job_id) {
            return Err(RegistryError::InvalidJobId);
        }
        let mut inner = self.lock_inner();
        if inner.active.is_some() {
            return Err(RegistryError::Busy);
        }
        let cancel = CancelToken::new();
        inner.active = Some(ActiveHeavyJob {
            job_id: job_id.clone(),
            state: JobState::Idle,
            pct: 0,
            started_at_ms: now_ms(),
            cancel: cancel.clone(),
        });
        drop(inner);
        let keep_awake = self.keep_awake.acquire();
        Ok(HeavyJobGuard {
            registry: self.clone(),
            job_id,
            cancel,
            finished: false,
            _keep_awake: keep_awake,
        })
    }

    pub fn has_active_heavy(&self) -> bool {
        self.lock_inner().active.is_some()
    }

    pub fn cancel(&self, job_id: &str) -> Result<(), RegistryError> {
        let mut inner = self.lock_inner();
        let Some(active) = inner.active.as_mut().filter(|job| job.job_id == job_id) else {
            return Err(RegistryError::NotFound);
        };
        active.cancel.cancel();
        if !active.state.is_terminal() && active.state != JobState::Cancelling {
            let _ = active.state.transition(JobState::Cancelling);
        }
        Ok(())
    }

    pub fn status(&self, job_id: &str) -> Option<JobSnapshot> {
        let inner = self.lock_inner();
        if let Some(active) = inner.active.as_ref().filter(|job| job.job_id == job_id) {
            return Some(active.snapshot());
        }
        inner
            .history
            .iter()
            .find(|job| job.job_id == job_id)
            .cloned()
    }

    pub fn list(&self) -> Vec<JobSnapshot> {
        let inner = self.lock_inner();
        let mut out = Vec::with_capacity(inner.history.len() + usize::from(inner.active.is_some()));
        if let Some(active) = &inner.active {
            out.push(active.snapshot());
        }
        out.extend(inner.history.iter().cloned());
        out
    }
}

impl HeavyJobGuard {
    pub fn job_id(&self) -> &str {
        &self.job_id
    }

    pub fn cancel_token(&self) -> CancelToken {
        self.cancel.clone()
    }

    pub fn state(&self) -> JobState {
        let inner = self.registry.lock_inner();
        inner
            .active
            .as_ref()
            .filter(|job| job.job_id == self.job_id)
            .map_or(JobState::Failed(JobErrorCode::Internal), |job| job.state)
    }

    pub fn transition(&self, next: JobState) -> Result<(), RegistryError> {
        let mut inner = self.registry.lock_inner();
        let Some(active) = inner
            .active
            .as_mut()
            .filter(|job| job.job_id == self.job_id)
        else {
            return Err(RegistryError::NotFound);
        };
        active
            .state
            .transition(next)
            .map_err(RegistryError::InvalidTransition)
    }

    pub fn set_progress(&self, pct: u8) {
        let mut inner = self.registry.lock_inner();
        if let Some(active) = inner
            .active
            .as_mut()
            .filter(|job| job.job_id == self.job_id)
        {
            active.pct = pct.min(100);
        }
    }

    pub fn finish(mut self, terminal: JobState) -> Result<(), RegistryError> {
        if !terminal.is_terminal() {
            return Err(RegistryError::InvalidTransition(InvalidTransition {
                from: self.state(),
                to: terminal,
            }));
        }
        let mut inner = self.registry.lock_inner();
        if !inner
            .active
            .as_ref()
            .is_some_and(|job| job.job_id == self.job_id)
        {
            return Err(RegistryError::NotFound);
        }
        let Some(mut active) = inner.active.take() else {
            return Err(RegistryError::NotFound);
        };
        if let Err(err) = active.state.transition(terminal) {
            inner.active = Some(active);
            return Err(RegistryError::InvalidTransition(err));
        }
        if terminal == JobState::Done {
            active.pct = 100;
        }
        inner.archive(active.snapshot());
        self.finished = true;
        Ok(())
    }
}

impl Drop for HeavyJobGuard {
    fn drop(&mut self) {
        if self.finished {
            return;
        }
        let mut inner = self.registry.lock_inner();
        if inner
            .active
            .as_ref()
            .is_some_and(|job| job.job_id == self.job_id)
        {
            if let Some(mut active) = inner.active.take() {
                active.cancel.cancel();
                if !active.state.is_terminal() {
                    active.state = JobState::Failed(JobErrorCode::Internal);
                }
                inner.archive(active.snapshot());
            }
        }
    }
}
