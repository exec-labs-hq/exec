//! Own every Loop writer so shutdown can prove that no lane still writes.
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const MAX_LANES: usize = 8;
const MAX_GRACE: Duration = Duration::from_secs(5);
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ShutdownOutcome {
    pub joined: usize,
    pub pending: usize,
    pub panicked: usize,
}
impl ShutdownOutcome {
    pub fn is_clean(self) -> bool {
        self.pending == 0 && self.panicked == 0
    }
}

pub struct LaneGroup {
    stop: Arc<AtomicBool>,
    lanes: Vec<JoinHandle<()>>,
    joined: usize,
    panicked: usize,
}
impl LaneGroup {
    pub fn new(stop: Arc<AtomicBool>) -> Self {
        Self {
            stop,
            lanes: Vec::new(),
            joined: 0,
            panicked: 0,
        }
    }
    /// The caller wraps task panics and reports lane health. Spawn refusal is
    /// returned so a missing writer cannot be silently called ready.
    pub fn spawn(
        &mut self,
        name: &str,
        task: impl FnOnce() + Send + 'static,
    ) -> std::io::Result<()> {
        if self.stop.load(Ordering::Acquire) || self.lanes.len() >= MAX_LANES || name.len() > 64 {
            return Err(std::io::Error::other("Loop lane admission is unavailable"));
        }
        self.lanes
            .push(std::thread::Builder::new().name(name.into()).spawn(task)?);
        Ok(())
    }
    /// Total wait is capped at five seconds, across all lanes. Join only handles
    /// whose completion is observable, retaining timed-out handles for a retry.
    pub fn shutdown(&mut self, grace: Duration) -> ShutdownOutcome {
        self.stop.store(true, Ordering::Release);
        let deadline = Instant::now() + grace.min(MAX_GRACE);
        loop {
            let mut index = 0;
            while index < self.lanes.len() {
                if self.lanes[index].is_finished() {
                    let handle = self.lanes.swap_remove(index);
                    self.joined += 1;
                    if handle.join().is_err() {
                        self.panicked += 1;
                    }
                } else {
                    index += 1;
                }
            }
            if self.lanes.is_empty() || Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(
                Duration::from_millis(5).min(deadline.saturating_duration_since(Instant::now())),
            );
        }
        ShutdownOutcome {
            joined: self.joined,
            pending: self.lanes.len(),
            panicked: self.panicked,
        }
    }
}
impl Drop for LaneGroup {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}
