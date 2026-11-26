//! Project- and run-scoped heavy-job admission, event-free `Notify` waiting, and cancellation (`SL16`).
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::super::state::JobState;
use super::{HeavyJobGuard, JobRegistry, JobSnapshot, RegistryError, RevealTarget};

impl JobRegistry {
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

    pub fn cancel_snapshot_for_epoch(
        &self,
        job_id: &str,
        epoch: u64,
    ) -> Result<JobSnapshot, RegistryError> {
        let res = self.lock_inner().cancel_matching(job_id, Some(epoch));
        if res.is_ok() {
            self.notify.notify_waiters();
        }
        res
    }

    pub fn status_for_epoch(&self, job_id: &str, epoch: u64) -> Option<JobSnapshot> {
        self.lock_inner().status_matching(job_id, Some(epoch))
    }

    pub fn reveal_target_for_epoch(&self, job_id: &str, epoch: u64) -> Option<RevealTarget> {
        self.lock_inner().reveal_matching(job_id, Some(epoch))
    }

    pub fn list(&self) -> Vec<JobSnapshot> {
        let inner = self.lock_inner();
        let mut out = Vec::with_capacity(inner.history.len() + usize::from(inner.active.is_some()));
        if let Some(active) = &inner.active {
            out.push(active.snapshot());
        }
        out.extend(inner.history.iter().map(|item| item.snapshot.clone()));
        out
    }

    pub fn start_heavy_scoped(
        self: &Arc<Self>,
        job_id: impl Into<String>,
        local_epoch: Option<u64>,
        project_id: Option<&str>,
        run_id: Option<&str>,
    ) -> Result<HeavyJobGuard, RegistryError> {
        self.admit_heavy(
            job_id.into(),
            local_epoch,
            project_id.map(str::to_owned),
            run_id.map(str::to_owned),
            false,
        )
    }

    pub fn start_ephemeral_scoped(
        self: &Arc<Self>,
        job_id: impl Into<String>,
        local_epoch: Option<u64>,
        project_id: Option<&str>,
        run_id: Option<&str>,
    ) -> Result<HeavyJobGuard, RegistryError> {
        self.admit_heavy(
            job_id.into(),
            local_epoch,
            project_id.map(str::to_owned),
            run_id.map(str::to_owned),
            true,
        )
    }

    pub fn has_active_for_project(&self, project_id: &str) -> bool {
        self.lock_inner()
            .active
            .as_ref()
            .is_some_and(|job| job.project_id.as_deref() == Some(project_id))
    }

    pub fn cancel_for_project(&self, project_id: &str) {
        let cancelled = {
            let mut inner = self.lock_inner();
            if let Some(active) = inner
                .active
                .as_mut()
                .filter(|job| job.project_id.as_deref() == Some(project_id))
            {
                active.cancel.cancel();
                if !active.state.is_terminal() && active.state != JobState::Cancelling {
                    let _ = active.state.transition(JobState::Cancelling);
                }
                true
            } else {
                false
            }
        };
        if cancelled {
            self.notify.notify_waiters();
        }
    }
    pub fn status_scoped(&self, job_id: &str, project_id: &str, epoch: u64) -> Option<JobSnapshot> {
        let inner = self.lock_inner();
        if let Some(active) = inner.active.as_ref().filter(|j| {
            j.job_id == job_id
                && j.local_epoch == Some(epoch)
                && j.project_id.as_deref() == Some(project_id)
        }) {
            return Some(active.snapshot());
        }
        inner
            .history
            .iter()
            .find(|item| {
                item.snapshot.job_id == job_id
                    && item.local_epoch == Some(epoch)
                    && item.project_id.as_deref() == Some(project_id)
            })
            .map(|item| item.snapshot.clone())
    }

    pub fn cancel_scoped(
        &self,
        job_id: &str,
        project_id: &str,
        epoch: u64,
    ) -> Result<(JobSnapshot, bool), RegistryError> {
        let mut inner = self.lock_inner();
        if let Some(active) = inner.active.as_mut().filter(|j| {
            j.job_id == job_id
                && j.local_epoch == Some(epoch)
                && j.project_id.as_deref() == Some(project_id)
        }) {
            active.cancel.cancel();
            if !active.state.is_terminal() && active.state != JobState::Cancelling {
                let _ = active.state.transition(JobState::Cancelling);
            }
            let snap = active.snapshot();
            drop(inner);
            self.notify.notify_waiters();
            return Ok((snap, true));
        }
        if let Some(archived) = inner.history.iter().find(|item| {
            item.snapshot.job_id == job_id
                && item.local_epoch == Some(epoch)
                && item.project_id.as_deref() == Some(project_id)
        }) {
            return Ok((archived.snapshot.clone(), false));
        }
        Err(RegistryError::NotFound)
    }

    pub fn cancel_by_run(&self, project_id: &str, run_id: &str, epoch: u64) -> Option<JobSnapshot> {
        let mut inner = self.lock_inner();
        let active = inner.active.as_mut().filter(|j| {
            j.local_epoch == Some(epoch)
                && j.project_id.as_deref() == Some(project_id)
                && j.run_id.as_deref() == Some(run_id)
        })?;
        active.cancel.cancel();
        if !active.state.is_terminal() && active.state != JobState::Cancelling {
            let _ = active.state.transition(JobState::Cancelling);
        }
        let snap = active.snapshot();
        drop(inner);
        self.notify.notify_waiters();
        Some(snap)
    }

    pub async fn wait_terminal_scoped(
        &self,
        job_id: &str,
        project_id: &str,
        epoch: u64,
        max_wait: Duration,
    ) -> Option<JobSnapshot> {
        let initial = self.status_scoped(job_id, project_id, epoch)?;
        if max_wait.is_zero() || initial.state.is_terminal() {
            return Some(initial);
        }
        let until = Instant::now() + max_wait;
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            let snap = self.status_scoped(job_id, project_id, epoch)?;
            if snap.state.is_terminal() {
                return Some(snap);
            }
            let now = Instant::now();
            if now >= until {
                return Some(snap);
            }
            if tokio::time::timeout(until - now, notified).await.is_err() {
                return self.status_scoped(job_id, project_id, epoch).or(Some(snap));
            }
        }
    }
}
