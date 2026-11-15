//! The one shared handle for looking at the screen: the grants and a clock.

use std::sync::Mutex;
use std::time::Instant;

use super::grants::Grants;

pub struct ScreenGrantState {
    grants: Mutex<Grants>,
    started: Instant,
}

impl Default for ScreenGrantState {
    fn default() -> Self {
        Self {
            grants: Mutex::default(),
            started: Instant::now(),
        }
    }
}

impl ScreenGrantState {
    /// Milliseconds since launch. Only differences matter, so no wall clock is needed.
    pub fn now_ms(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    /// Run `f` on the grants with the current time. A poisoned lock still holds whole data.
    pub fn with<R>(&self, f: impl FnOnce(&mut Grants, u64) -> R) -> R {
        let now = self.now_ms();
        let mut guard = self
            .grants
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        f(&mut guard, now)
    }

    /// Revoke every open screen grant immediately.
    pub fn clear_all(&self) {
        self.with(|grants, _| grants.clear_all());
    }
}
