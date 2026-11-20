//! Single-heavy-job registry with bounded activity history, epoch fencing, and RAII keep-awake.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::sync::Notify;

use super::cancel::CancelToken;
pub use super::keep_awake::{KeepAwakeBackend, KeepAwakeCounter, KeepAwakeGuard};
use super::registry_types::{ActiveHeavyJob, RegistryInner};
#[allow(unused_imports)]
pub use super::registry_types::{
    ExportEventPayload, ExportJobError, ExportOutputInfo, ExportStatusPayload, JobSnapshot,
    RegistryError, RevealTarget,
};
use super::state::{now_ms, InvalidTransition, JobErrorCode, JobState};
use crate::studio::video::validate_job_id;

#[path = "registry_scoped.rs"]
mod scoped;

pub struct JobRegistry {
    keep_awake: Arc<KeepAwakeCounter>,
    pub(super) notify: Notify,
    inner: Mutex<RegistryInner>,
}

pub struct HeavyJobGuard {
    registry: Arc<JobRegistry>,
    job_id: String,
    admitted_clear_epoch: u64,
    cancel: CancelToken,
    finished: AtomicBool,
    _keep_awake: KeepAwakeGuard,
}

impl JobRegistry {
    pub fn new(keep_awake: Arc<dyn KeepAwakeBackend>) -> Arc<Self> {
        Arc::new(Self {
            keep_awake: KeepAwakeCounter::new(keep_awake),
            notify: Notify::new(),
            inner: Mutex::new(RegistryInner::default()),
        })
    }

    pub(super) fn lock_inner(&self) -> MutexGuard<'_, RegistryInner> {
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
        self.admit_heavy(job_id.into(), None, None, None)
    }

    pub fn start_heavy_for_epoch(
        self: &Arc<Self>,
        job_id: impl Into<String>,
        local_epoch: Option<u64>,
    ) -> Result<HeavyJobGuard, RegistryError> {
        self.admit_heavy(job_id.into(), local_epoch, None, None)
    }

    pub(super) fn admit_heavy(
        self: &Arc<Self>,
        job_id: String,
        local_epoch: Option<u64>,
        project_id: Option<String>,
        run_id: Option<String>,
    ) -> Result<HeavyJobGuard, RegistryError> {
        if !validate_job_id(&job_id) {
            return Err(RegistryError::InvalidJobId);
        }
        let mut inner = self.lock_inner();
        if inner.active.is_some() {
            return Err(RegistryError::Busy);
        }
        let admitted_clear_epoch = inner.clear_epoch;
        let cancel = CancelToken::new();
        inner.active = Some(ActiveHeavyJob {
            job_id: job_id.clone(),
            local_epoch,
            project_id,
            run_id,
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
            admitted_clear_epoch,
            cancel,
            finished: AtomicBool::new(false),
            _keep_awake: keep_awake,
        })
    }

    pub fn has_active_heavy(&self) -> bool {
        self.lock_inner().active.is_some()
    }

    pub fn clear(&self) {
        self.lock_inner().clear();
        self.notify.notify_waiters();
    }

    pub fn cancel(&self, job_id: &str) -> Result<(), RegistryError> {
        self.cancel_snapshot(job_id).map(|_| ())
    }

    pub fn cancel_snapshot(&self, job_id: &str) -> Result<JobSnapshot, RegistryError> {
        let res = self.lock_inner().cancel_matching(job_id, None);
        if res.is_ok() {
            self.notify.notify_waiters();
        }
        res
    }

    pub fn status(&self, job_id: &str) -> Option<JobSnapshot> {
        self.lock_inner().status_matching(job_id, None)
    }

    pub fn reveal_target(&self, job_id: &str) -> Option<RevealTarget> {
        self.lock_inner().reveal_matching(job_id, None)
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

    pub fn snapshot(&self) -> Option<JobSnapshot> {
        let inner = self.registry.lock_inner();
        inner
            .active
            .as_ref()
            .filter(|job| job.job_id == self.job_id)
            .map(ActiveHeavyJob::snapshot)
    }

    pub fn transition(&self, next: JobState) -> Result<(), RegistryError> {
        let mut inner = self.registry.lock_inner();
        let Some(active) = inner.active.as_mut().filter(|j| j.job_id == self.job_id) else {
            return Err(RegistryError::NotFound);
        };
        active
            .state
            .transition(next)
            .map_err(RegistryError::InvalidTransition)?;
        drop(inner);
        self.registry.notify.notify_waiters();
        Ok(())
    }

    pub fn set_progress(&self, pct: u8) -> u8 {
        let mut inner = self.registry.lock_inner();
        if let Some(active) = inner.active.as_mut().filter(|j| j.job_id == self.job_id) {
            active.pct = pct.min(100).max(active.pct);
            let out = active.pct;
            drop(inner);
            self.registry.notify.notify_waiters();
            return out;
        }
        pct.min(100)
    }

    pub fn abort_unstarted(&self) {
        let mut inner = self.registry.lock_inner();
        if inner
            .active
            .as_ref()
            .is_some_and(|job| job.job_id == self.job_id)
        {
            inner.active = None;
        }
        self.finished.store(true, Ordering::Release);
        drop(inner);
        self.registry.notify.notify_waiters();
    }

    pub fn finish(self, terminal: JobState) -> Result<(), RegistryError> {
        self.finish_detailed(terminal, None, None, None).map(|_| ())
    }

    pub fn finish_detailed(
        &self,
        terminal: JobState,
        error: Option<ExportJobError>,
        output: Option<ExportOutputInfo>,
        reveal: Option<RevealTarget>,
    ) -> Result<JobSnapshot, RegistryError> {
        if !terminal.is_terminal() {
            return Err(RegistryError::InvalidTransition(InvalidTransition {
                from: self.state(),
                to: terminal,
            }));
        }
        let mut inner = self.registry.lock_inner();
        self.finished.store(true, Ordering::Release);
        let Some(mut active) = inner.active.take() else {
            return Err(RegistryError::NotFound);
        };
        if active.job_id != self.job_id {
            inner.active = Some(active);
            return Err(RegistryError::NotFound);
        }
        if terminal == JobState::Cancelled && active.state != JobState::Cancelling {
            let _ = active.state.transition(JobState::Cancelling);
        }
        if let Err(err) = active.state.transition(terminal) {
            self.finished.store(false, Ordering::Release);
            inner.active = Some(active);
            return Err(RegistryError::InvalidTransition(err));
        }
        if terminal == JobState::Done {
            active.pct = 100;
        }
        let mut snap = active.snapshot();
        snap.error = error;
        snap.output = output;
        inner.archive(
            active.local_epoch,
            active.project_id,
            self.admitted_clear_epoch,
            snap.clone(),
            reveal,
        );
        drop(inner);
        self.registry.notify.notify_waiters();
        Ok(snap)
    }
}

impl Drop for HeavyJobGuard {
    fn drop(&mut self) {
        if self.finished.load(Ordering::Acquire) {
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
                let mut snap = active.snapshot();
                if matches!(snap.state, JobState::Failed(JobErrorCode::Internal)) {
                    snap.error = Some(ExportJobError {
                        code: JobErrorCode::Internal,
                        message: JobErrorCode::Internal.user_message().to_owned(),
                        stderr_tail: None,
                    });
                }
                inner.archive(
                    active.local_epoch,
                    active.project_id,
                    self.admitted_clear_epoch,
                    snap,
                    None,
                );
                drop(inner);
                self.registry.notify.notify_waiters();
            }
        }
    }
}
