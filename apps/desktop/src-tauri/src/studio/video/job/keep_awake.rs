//! Reference-counted keep-awake guard wrapping the idempotent `crate::keep_awake::KeepAwake`.

use std::sync::{Arc, Mutex};

pub trait KeepAwakeBackend: Send + Sync {
    fn set(&self, active: bool) -> bool;
}

impl KeepAwakeBackend for crate::keep_awake::KeepAwake {
    fn set(&self, active: bool) -> bool {
        crate::keep_awake::KeepAwake::set(self, active)
    }
}

pub struct KeepAwakeCounter {
    backend: Arc<dyn KeepAwakeBackend>,
    count: Mutex<usize>,
}

pub struct KeepAwakeGuard {
    counter: Arc<KeepAwakeCounter>,
}

impl KeepAwakeCounter {
    pub fn new(backend: Arc<dyn KeepAwakeBackend>) -> Arc<Self> {
        Arc::new(Self {
            backend,
            count: Mutex::new(0),
        })
    }

    /// Calls `backend.set(true)` strictly on the 0 -> 1 transition.
    pub fn acquire(self: &Arc<Self>) -> KeepAwakeGuard {
        let mut count = self
            .count
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *count = count.saturating_add(1);
        if *count == 1 {
            self.backend.set(true);
        }
        KeepAwakeGuard {
            counter: self.clone(),
        }
    }

    pub fn active_count(&self) -> usize {
        *self
            .count
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Drop for KeepAwakeGuard {
    /// Calls `backend.set(false)` strictly on the 1 -> 0 transition.
    fn drop(&mut self) {
        let mut count = self
            .counter
            .count
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *count = count.saturating_sub(1);
        if *count == 0 {
            self.counter.backend.set(false);
        }
    }
}
