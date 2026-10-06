//! Cooperative ownership of daemon Loop writers, including interruptible idle waits.
use crate::lifecycle::{LaneGroup, ShutdownOutcome};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex,
};
use std::time::Duration;

struct Signal {
    stop: Arc<AtomicBool>,
    gate: Mutex<()>,
    wake: Condvar,
}
#[derive(Clone)]
pub(crate) struct StopToken(Arc<Signal>);
impl StopToken {
    pub(crate) fn is_stopped(&self) -> bool {
        self.0.stop.load(Ordering::Acquire)
    }
    pub(crate) fn wait(&self, duration: Duration) -> bool {
        let guard = self.0.gate.lock().unwrap_or_else(|p| p.into_inner());
        if self.is_stopped() {
            return true;
        }
        let _guard = self
            .0
            .wake
            .wait_timeout_while(guard, duration, |_| !self.is_stopped())
            .unwrap_or_else(|p| p.into_inner());
        self.is_stopped()
    }
    fn request(&self) {
        // Holding the same gate closes the check-then-wait lost-wakeup window.
        let _guard = self.0.gate.lock().unwrap_or_else(|p| p.into_inner());
        self.0.stop.store(true, Ordering::Release);
        self.0.wake.notify_all();
    }
}

pub(crate) struct WorkerOwner {
    lanes: LaneGroup,
    token: StopToken,
}
impl Default for WorkerOwner {
    fn default() -> Self {
        Self::new()
    }
}
impl WorkerOwner {
    pub(crate) fn new() -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let token = StopToken(Arc::new(Signal {
            stop: stop.clone(),
            gate: Mutex::new(()),
            wake: Condvar::new(),
        }));
        Self {
            lanes: LaneGroup::new(stop),
            token,
        }
    }
    pub(crate) fn spawn(
        &mut self,
        name: &str,
        task: impl FnOnce(StopToken) + Send + 'static,
    ) -> std::io::Result<()> {
        let token = self.token.clone();
        self.lanes.spawn(name, move || task(token))
    }
    pub(crate) fn request_stop(&self) {
        self.token.request();
    }
    pub(crate) fn join(&mut self, grace: Duration) -> ShutdownOutcome {
        self.request_stop();
        self.lanes.shutdown(grace)
    }
}
impl Drop for WorkerOwner {
    fn drop(&mut self) {
        self.token.request();
    }
}
#[cfg(test)]
#[path = "worker_owner_tests.rs"]
mod tests;
