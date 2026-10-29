//! Waking an agent that is parked waiting for a message.
//!
//! A waiter registers before it looks at the ledger and sleeps only afterwards,
//! and a sender commits before it notifies, so a message can never fall between
//! the look and the sleep. Each waiter has its own slot, so a message wakes only
//! the agent it is for, and nothing is kept for an agent that is not waiting.

use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Instant;

#[derive(Default)]
struct Slot {
    state: Mutex<SlotState>,
    wake: Condvar,
}

#[derive(Default)]
struct SlotState {
    notified: bool,
    cancelled: bool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Why a wait ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Woken {
    /// Something was committed for the agent. Look again.
    Notified,
    TimedOut,
    Cancelled,
}

#[derive(Default)]
pub struct Notifier {
    waiting: Mutex<HashMap<String, Vec<Arc<Slot>>>>,
}

impl Notifier {
    /// Start waiting for `worker_id`. Dropping the waiter stops it.
    pub fn waiter(self: &Arc<Self>, worker_id: &str) -> Waiter {
        let slot = Arc::new(Slot::default());
        lock(&self.waiting)
            .entry(worker_id.to_string())
            .or_default()
            .push(slot.clone());
        Waiter {
            notifier: self.clone(),
            worker_id: worker_id.to_string(),
            slot,
        }
    }

    /// Wake whoever waits for any of `worker_ids`. Call after the commit.
    pub fn notify<S: AsRef<str>>(&self, worker_ids: &[S]) {
        let waiting = lock(&self.waiting);
        for slots in worker_ids.iter().filter_map(|id| waiting.get(id.as_ref())) {
            for slot in slots {
                lock(&slot.state).notified = true;
                slot.wake.notify_all();
            }
        }
    }
}

pub struct Waiter {
    notifier: Arc<Notifier>,
    worker_id: String,
    slot: Arc<Slot>,
}

/// Ends one wait from another thread, such as when the call is cancelled.
#[derive(Clone)]
pub struct Canceller(Arc<Slot>);

impl Canceller {
    pub fn cancel(&self) {
        lock(&self.0.state).cancelled = true;
        self.0.wake.notify_all();
    }
}

impl Waiter {
    pub fn canceller(&self) -> Canceller {
        Canceller(self.slot.clone())
    }

    /// Sleep until notified, cancelled, or `deadline`. A notification that came
    /// after the waiter was created is not lost, however early it came.
    pub fn wait(&self, deadline: Instant) -> Woken {
        let mut state = lock(&self.slot.state);
        loop {
            if state.cancelled {
                return Woken::Cancelled;
            }
            if state.notified {
                state.notified = false;
                return Woken::Notified;
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Woken::TimedOut;
            }
            state = self
                .slot
                .wake
                .wait_timeout(state, left)
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .0;
        }
    }
}

impl Drop for Waiter {
    fn drop(&mut self) {
        let mut waiting = lock(&self.notifier.waiting);
        if let Some(slots) = waiting.get_mut(&self.worker_id) {
            slots.retain(|slot| !Arc::ptr_eq(slot, &self.slot));
            if slots.is_empty() {
                waiting.remove(&self.worker_id);
            }
        }
    }
}
