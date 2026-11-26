use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Mutex;

use tokio::sync::watch;

/// Shared handle for waking the runtime when something changes, instead of
/// waiting out the tick.
///
/// The wake is a hint. Every piece of work is durable in SQLite, so a lost wake
/// costs latency and never correctness.
pub struct LoopWakeReceiver {
    rx: watch::Receiver<u64>,
}

impl LoopWakeReceiver {
    pub async fn wait(&mut self) {
        let _ = self.rx.changed().await;
    }
}

pub struct LoopScheduleRuntime {
    wake: watch::Sender<u64>,
    /// Since when Exec has been demonstrably available, in wall-clock time.
    ///
    /// A schedule cannot fire while the process is not running, and it cannot
    /// fire while the Mac is asleep. This is what an occurrence before it is
    /// measured against, and the claim it supports is deliberately modest:
    /// Exec was *unavailable* at that time. It does not claim to know which
    /// kind of unavailable - the Mac asleep, Exec not running, the machine
    /// suspended mid-tick - because nothing observable here can tell those
    /// apart, and naming one of them would be a guess presented as a fact.
    ///
    /// Two things move it. A wall-clock gap in the durable heartbeat, which is
    /// evidence that no pass ran across that interval; and an observed sleep or
    /// suspension between two ticks of this process.
    available_since_ms: AtomicI64,
    health: Mutex<HashMap<&'static str, PassHealth>>,
}

/// What one background pass has managed lately.
#[derive(Debug, Clone, Default)]
pub struct PassHealth {
    pub last_success_ms: Option<i64>,
    pub last_failure_ms: Option<i64>,
    pub last_failure_reason: Option<&'static str>,
}

impl LoopScheduleRuntime {
    pub fn new() -> Self {
        let (wake, _) = watch::channel(0_u64);
        Self {
            wake,
            available_since_ms: AtomicI64::new(chrono::Utc::now().timestamp_millis()),
            health: Mutex::new(HashMap::new()),
        }
    }

    /// Ask the runtime to look now rather than at the next tick.
    pub fn wake(&self) {
        self.wake.send_modify(|generation| {
            *generation = generation.wrapping_add(1);
        });
    }

    pub fn subscribe_wakes(&self) -> LoopWakeReceiver {
        LoopWakeReceiver {
            rx: self.wake.subscribe(),
        }
    }

    pub fn available_since_ms(&self) -> i64 {
        self.available_since_ms.load(Ordering::Relaxed)
    }

    /// Exec has been available at least since this moment, so the watermark
    /// must not claim otherwise.
    ///
    /// Called with the last durable heartbeat when the gap since it is small
    /// enough to be ordinary. A restart that took a second is continuity, not
    /// downtime, and reporting it as downtime would blame the process for an
    /// occurrence it never missed.
    pub fn observed_continuity(&self, since_ms: i64) {
        let _ =
            self.available_since_ms
                .try_update(Ordering::Relaxed, Ordering::Relaxed, |current| {
                    (since_ms < current).then_some(since_ms)
                });
    }

    /// Exec was not available until this moment. Nothing scheduled could have
    /// run before it.
    ///
    /// Monotonic in one direction on purpose: a later pass observing an older
    /// gap must not move the watermark backwards and start claiming
    /// unavailability for time that has since been covered.
    pub fn observed_downtime(&self, until_ms: i64) {
        let _ =
            self.available_since_ms
                .try_update(Ordering::Relaxed, Ordering::Relaxed, |current| {
                    (until_ms > current).then_some(until_ms)
                });
    }

    pub fn record(&self, name: &'static str, outcome: Result<(), &'static str>, at_ms: i64) {
        let mut health = match self.health.lock() {
            Ok(health) => health,
            Err(poisoned) => poisoned.into_inner(),
        };
        let entry = health.entry(name).or_default();
        match outcome {
            Ok(()) => entry.last_success_ms = Some(at_ms),
            Err(reason) => {
                entry.last_failure_ms = Some(at_ms);
                entry.last_failure_reason = Some(reason);
                // A pass that failed is not fatal, and the next tick tries
                // again, but a failure nobody can see is how a scheduler stops
                // quietly. The reason code is finite and carries no content.
                tracing::warn!(target: "loops", pass = name, reason, "schedule pass failed");
            }
        }
    }
}

impl Default for LoopScheduleRuntime {
    fn default() -> Self {
        Self::new()
    }
}
