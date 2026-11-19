//! Idle retirement of the Harness Host (`EXEC_OPT_HARNESS_IDLE`).
//!
//! The host is retired only on proof that nothing owns it: no request, session binding, turn or
//! content callback in the epoch, no committed child task, no send or scoped session in the
//! runtime, and no caller admitted for the whole quiet period. The decision and the state swap
//! share one `state` lock with admission, so a caller either gets the host before retirement or
//! waits for exactly one fresh start.

use std::time::{Duration, Instant};

use super::*;
use crate::lifecycle_switch::{self, HARNESS_IDLE};

/// Quiet time after the last admission before a host with no work is retired.
pub const IDLE_RETIREMENT_AFTER: Duration = Duration::from_secs(5 * 60);
const CHECK_EVERY: Duration = Duration::from_secs(30);

impl HarnessHostRuntime {
    pub(super) fn note_admission(&self) {
        *self
            .last_admitted
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Instant::now();
    }

    fn quiet_for(&self, quiet: Duration) -> bool {
        self.last_admitted
            .lock()
            .map(|admitted| admitted.elapsed() >= quiet)
            .unwrap_or(false)
    }

    /// Runtime-owned work that a bridge cannot see. Evaluated while holding `self.state`
    /// (`state -> {sends_in_flight, scoped_sessions, scoped_session_watchers, background_liveness}`)
    /// so no send or scoped session can slip in between the check and the transition to `Retiring`.
    fn owns_runtime_work(&self) -> bool {
        self.sends_in_flight
            .lock()
            .map_or(true, |sends| !sends.is_empty())
            || self.scoped_sessions.lock().map_or(true, |s| !s.is_empty())
            || self
                .scoped_session_watchers
                .lock()
                .map_or(true, |w| !w.is_empty())
            || !self.background_liveness.is_empty()
    }

    /// Stops the running host when it owns no work and no caller was admitted for `quiet`.
    /// Blocking, like `bridge`. Returns whether the child stopped and the runtime is `Vacant`.
    pub fn retire_if_unleased(&self, quiet: Duration) -> bool {
        let (user_id, bridge) = {
            let Ok(mut state) = self.state.lock() else {
                return false;
            };
            let (user_id, bridge) = match &*state {
                RuntimeState::Running { user_id, bridge }
                    if bridge.is_unleased()
                        && self.quiet_for(quiet)
                        && !self.owns_runtime_work() =>
                {
                    (user_id.clone(), bridge.clone())
                }
                _ => return false,
            };
            // Callers needing a host wait on `started` for retirement to finish, while
            // session queries see authoritative zero-session absence instead of `Starting`.
            *state = RuntimeState::Retiring(bridge.clone());
            (user_id, bridge)
        };
        bridge.shutdown();
        let stopped = bridge.wait_for_disconnect(deadlines::HARNESS_START_WAIT_BOUND);
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !matches!(&*state, RuntimeState::Retiring(current) if Arc::ptr_eq(current, &bridge)) {
            self.started.notify_all();
            return false;
        }
        if stopped.is_err() {
            // The old reader still owns its fence; keep it rather than orphan it.
            *state = RuntimeState::Running { user_id, bridge };
            self.started.notify_all();
            return false;
        }
        self.health_supervisor_generation
            .fetch_add(1, Ordering::AcqRel);
        *state = RuntimeState::Vacant;
        self.started.notify_all();
        true
    }

    /// Checks every 30s while `EXEC_OPT_HARNESS_IDLE=1`. Holds the runtime weakly so it never
    /// outlives it, and does the blocking stop off the async workers.
    pub fn spawn_idle_retirement(self: &Arc<Self>, runtime: &tokio::runtime::Handle) {
        let weak = Arc::downgrade(self);
        runtime.spawn(async move {
            loop {
                tokio::time::sleep(CHECK_EVERY).await;
                let Some(owner) = weak.upgrade() else {
                    return;
                };
                if !lifecycle_switch::enabled(HARNESS_IDLE) {
                    continue;
                }
                let _ = tokio::task::spawn_blocking(move || {
                    owner.retire_if_unleased(IDLE_RETIREMENT_AFTER)
                })
                .await;
            }
        });
    }
}

#[cfg(test)]
#[path = "host_retirement_tests.rs"]
mod tests;
