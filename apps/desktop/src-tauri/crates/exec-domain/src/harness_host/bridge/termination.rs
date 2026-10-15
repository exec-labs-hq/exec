//! Process death and cleanup completion are distinct lifecycle facts.
use super::*;

/// Independent physical facts about ONE Host epoch (contracts 12.4.2).
///
/// `process_reaped` means the Host group LEADER was reaped (`try_wait` returned a
/// status, or `child.wait()` succeeded). `reader_cleaned` means the reader thread
/// finished its drain and `observer.disconnected()`. Neither says anything about
/// individual descendant processes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct StopFacts {
    pub process_reaped: bool,
    pub reader_cleaned: bool,
}

/// `Acknowledged` iff BOTH facts are true.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StopProof {
    Acknowledged,
    Pending(StopFacts),
}

impl StopFacts {
    fn proof(self) -> StopProof {
        if self.process_reaped && self.reader_cleaned {
            StopProof::Acknowledged
        } else {
            StopProof::Pending(self)
        }
    }
}

/// References nothing else (not `Shared`, not the observer, not the slot map), so a
/// retained `Arc<StopWitness>` can never form a cycle with the bridge.
pub(crate) struct StopWitness {
    pub(super) facts: Mutex<StopFacts>,
    changed: Condvar,
}

impl std::fmt::Debug for StopWitness {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("StopWitness")
            .field("facts", &self.facts())
            .finish()
    }
}

impl StopWitness {
    pub(crate) fn new() -> Arc<StopWitness> {
        Arc::new(StopWitness {
            facts: Mutex::new(StopFacts::default()),
            changed: Condvar::new(),
        })
    }

    fn facts(&self) -> StopFacts {
        *self
            .facts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn mark(&self, update: impl FnOnce(&mut StopFacts)) {
        let mut facts = self
            .facts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        update(&mut facts);
        drop(facts);
        self.changed.notify_all();
    }

    /// Idempotent: lock, set, notify.
    pub(super) fn mark_process_reaped(&self) {
        self.mark(|facts| facts.process_reaped = true);
    }

    /// Idempotent: lock, set, notify.
    pub(super) fn mark_reader_cleaned(&self) {
        self.mark(|facts| facts.reader_cleaned = true);
    }

    /// Non-blocking snapshot. Safe to read while holding another lock: this mutex never calls out.
    pub(crate) fn proof(&self) -> StopProof {
        self.facts().proof()
    }

    /// BLOCKING: never call on an async thread. Waits until both facts hold or `bound` elapses.
    pub(crate) fn wait_acknowledged(&self, bound: Duration) -> StopProof {
        let facts = self
            .facts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (facts, _) = self
            .changed
            .wait_timeout_while(facts, bound, |facts| {
                facts.proof() != StopProof::Acknowledged
            })
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        facts.proof()
    }

    /// A witness that already holds both facts, for owning tests outside the bridge module.
    #[cfg(test)]
    pub(crate) fn acknowledged_for_test() -> Arc<StopWitness> {
        let witness = StopWitness::new();
        witness.mark_process_reaped();
        witness.mark_reader_cleaned();
        witness
    }
}

impl HarnessHostBridge {
    /// Queue saturation is diagnostic pressure, not proof of process death.
    pub(crate) fn is_terminal(&self) -> bool {
        self.shared.terminal.load(Ordering::Acquire)
    }

    /// The physical-stop witness of exactly this Host epoch.
    pub(crate) fn stop_witness(&self) -> Arc<StopWitness> {
        self.shared.stop.clone()
    }

    /// A replacement cannot own streams while the old reader still cleans
    /// interrupted output. Timeout leaves that old fence owned by the runtime.
    pub(crate) fn wait_for_disconnect(&self, bound: Duration) -> Result<(), String> {
        let (finished, signal) = &self.shared.reader_finished;
        let finished = finished
            .lock()
            .map_err(|_| "Coding agent cleanup is unavailable.".to_string())?;
        let (finished, _) = signal
            .wait_timeout_while(finished, bound, |finished| !*finished)
            .map_err(|_| "Coding agent cleanup is unavailable.".to_string())?;
        if !*finished {
            return Err("Coding agents are still stopping. Try again shortly.".into());
        }
        Ok(())
    }
}
