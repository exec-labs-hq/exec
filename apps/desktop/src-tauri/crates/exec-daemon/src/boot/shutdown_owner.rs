//! Loop recovery exit evidence: owned lanes stop before every Store writer is fenced.
use crate::lifecycle::{PreviousExit, ShutdownMarker, ShutdownOutcome};
use crate::loop_engine::worker_owner::WorkerOwner;
use exec_domain::loops::schedule::runner::ScheduleControl;
use exec_domain::store::Store;
use std::path::Path;
use std::time::{Duration, Instant};

pub(crate) struct ShutdownOwner {
    pub(crate) workers: WorkerOwner,
    pub(crate) scheduler: Option<ScheduleControl>,
    pub(crate) oss_backend: Option<crate::oss_backend::OssBackendHandle>,
    pub(crate) previous: PreviousExit,
    marker: ShutdownMarker,
}
impl ShutdownOwner {
    pub(crate) fn begin(root: &Path) -> std::io::Result<Self> {
        let (marker, previous) = ShutdownMarker::begin(root)?;
        Ok(Self {
            workers: WorkerOwner::new(),
            scheduler: None,
            oss_backend: None,
            previous,
            marker,
        })
    }
    /// Signal every owner first. Five seconds is one total deadline, not a
    /// separate timeout per engine, boot lane, or scheduler pass.
    pub(crate) fn join(
        &mut self,
        mut engine: Option<&mut WorkerOwner>,
        grace: Duration,
    ) -> ShutdownOutcome {
        let deadline = Instant::now() + grace.min(Duration::from_secs(5));
        self.workers.request_stop();
        if let Some(owner) = engine.as_deref_mut() {
            owner.request_stop();
        }
        if let Some(owner) = self.scheduler.as_ref() {
            owner.request_stop();
        }
        let mut result = ShutdownOutcome::default();
        if let Some(owner) = engine {
            add(&mut result, owner.join(remaining(deadline)));
        }
        add(&mut result, self.workers.join(remaining(deadline)));
        if let Some(owner) = self.scheduler.as_mut() {
            let joined = owner.join(remaining(deadline));
            add(
                &mut result,
                ShutdownOutcome {
                    joined: joined.joined,
                    pending: joined.pending,
                    panicked: joined.panicked,
                },
            );
        }
        result
    }
    /// Unrelated background work may still be cancelling. The exclusive Store
    /// close proves no DB writer is active and refuses every future writer.
    /// This marker describes Loop recovery, not unrelated agent-process exit.
    pub(crate) fn finish(
        &mut self,
        outcome: ShutdownOutcome,
        store: &Store,
        now_ms: i64,
    ) -> std::io::Result<bool> {
        if let Some(mut oss) = self.oss_backend.take() {
            oss.shutdown();
        }
        if !outcome.is_clean() {
            return Ok(false);
        }
        let checkpointed = store.shutdown_close_and_checkpoint();
        self.marker.finish(outcome, checkpointed, now_ms)
    }
}
fn remaining(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}
fn add(total: &mut ShutdownOutcome, outcome: ShutdownOutcome) {
    total.joined += outcome.joined;
    total.pending += outcome.pending;
    total.panicked += outcome.panicked;
}
#[cfg(test)]
#[path = "shutdown_owner_tests.rs"]
mod tests;
