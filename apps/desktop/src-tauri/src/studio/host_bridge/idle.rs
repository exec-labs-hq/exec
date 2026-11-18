//! Reversible idle stop of the Studio host (`EXEC_OPT_STUDIO_IDLE`).
//!
//! The boot lock is the single admission gate: it is held for a start and for an idle stop, so a
//! request that arrives mid-stop waits for the old child to exit and then boots a fresh one. The
//! host itself decides whether it is idle (`host.evict` on its dispatch tail), so unsaved edits,
//! open clients, running agents and paid generations always keep it alive.
use std::sync::atomic::AtomicUsize;

use super::*;
use crate::lifecycle_switch;

/// Quiet time with no request before the host is asked whether it can stop.
pub(super) const IDLE_AFTER: Duration = Duration::from_secs(60);
const EVICT_DEADLINE: Duration = Duration::from_secs(3);
const STOP_GRACE: Duration = Duration::from_secs(5);

/// Who owns the host right now. Derived from the boot lock, never stored, so it cannot drift.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Phase {
    Idle,
    Starting,
    Ready,
    StoppingForIdle,
}

/// Counts admitted requests and remembers when the last one finished.
pub(crate) struct Tracker {
    leases: AtomicUsize,
    last_active: Mutex<Instant>,
    stopping: AtomicBool,
}

/// An admitted request. It is taken before the host is ensured, so an idle stop that sees zero
/// leases under the boot lock can never strand a request that already chose this host.
pub(crate) struct Lease<'a>(&'a Tracker);

/// Owned twin of [`Lease`] for background jobs and settlements that outlive a borrowed stack frame.
pub(crate) struct OwnedLease(Arc<HostBridge>);

impl Tracker {
    pub(super) fn new() -> Self {
        Self {
            leases: AtomicUsize::new(0),
            last_active: Mutex::new(Instant::now()),
            stopping: AtomicBool::new(false),
        }
    }

    pub(super) fn lease(&self) -> Lease<'_> {
        self.leases.fetch_add(1, Ordering::SeqCst);
        Lease(self)
    }

    pub(super) fn touch(&self) {
        *self.last_active.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
    }

    fn quiet_for(&self, quiet: Duration) -> bool {
        self.leases.load(Ordering::SeqCst) == 0
            && self
                .last_active
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .elapsed()
                >= quiet
    }
}

impl Drop for Lease<'_> {
    fn drop(&mut self) {
        self.0.touch();
        self.0.leases.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Drop for OwnedLease {
    fn drop(&mut self) {
        self.0.idle.touch();
        self.0.idle.leases.fetch_sub(1, Ordering::SeqCst);
    }
}

impl HostBridge {
    pub(crate) fn lease(&self) -> Lease<'_> {
        self.idle.lease()
    }

    pub(crate) fn owned_lease(self: &Arc<Self>) -> OwnedLease {
        self.idle.leases.fetch_add(1, Ordering::SeqCst);
        OwnedLease(self.clone())
    }

    pub(crate) fn phase(&self) -> Phase {
        if self.idle.stopping.load(Ordering::Acquire) {
            Phase::StoppingForIdle
        } else if self.boot.try_lock().is_err() {
            Phase::Starting
        } else if self.ready_current().is_some() {
            Phase::Ready
        } else {
            Phase::Idle
        }
    }

    /// Called once per health tick. Cheap when the switch is off or the host is busy.
    pub(super) fn maybe_retire_idle(self: &Arc<Self>) {
        if !lifecycle_switch::enabled(lifecycle_switch::STUDIO_IDLE)
            || !self.idle.quiet_for(IDLE_AFTER)
        {
            return;
        }
        let owner = self.clone();
        tauri::async_runtime::spawn(async move { owner.retire_if_quiet(IDLE_AFTER).await });
    }

    /// Stops the host when it has been quiet and the host agrees it holds no work. Returns whether
    /// the child stopped. Any doubt keeps the host and restarts the quiet period.
    pub(super) async fn retire_if_quiet(self: &Arc<Self>, quiet: Duration) -> bool {
        // A start or another stop already owns the host.
        let Ok(boot) = self.boot.clone().try_lock_owned() else {
            return false;
        };
        let epoch = self.epoch.load(Ordering::Acquire);
        let Some(connection) = self.ready_current().filter(|_| self.require(epoch).is_ok()) else {
            return false;
        };
        if !self.idle.quiet_for(quiet) {
            return false;
        }
        // Clear `desired` first so the health monitor never respawns what is being stopped.
        self.idle.stopping.store(true, Ordering::Release);
        self.desired.store(false, Ordering::Release);
        let stopped = self.evict_and_stop(&connection).await;
        if stopped {
            self.started.store(false, Ordering::Release);
        } else {
            self.idle.touch();
        }
        // A request that arrived mid-stop already raised `desired` and holds a lease; keep it
        // monitored. With no lease the host stays down until the next admission.
        let wanted = !stopped || self.idle.leases.load(Ordering::SeqCst) > 0;
        self.desired
            .store(wanted && self.require(epoch).is_ok(), Ordering::Release);
        self.idle.stopping.store(false, Ordering::Release);
        drop(boot);
        stopped
    }

    async fn evict_and_stop(&self, connection: &Arc<Connection>) -> bool {
        let Ok(id) = self.next_request_id() else {
            return false;
        };
        let Ok(mut ticket) = connection.request(id, "host.evict", json!({}), EVICT_DEADLINE) else {
            return false;
        };
        let Ok(settled) = tokio::time::timeout(EVICT_DEADLINE, ticket.settle()).await else {
            return false;
        };
        let idle = settled
            .result
            .ok()
            .and_then(|value| value.get("idle").and_then(Value::as_bool))
            .unwrap_or(false);
        if !idle {
            return false;
        }
        connection.shutdown(STOP_GRACE).await;
        // Retention ends only after confirmed process exit, never after elapsed grace.
        super::startup::retain_until_exit(connection).await;
        let mut current = self.current.lock().unwrap_or_else(|e| e.into_inner());
        if current
            .as_ref()
            .is_some_and(|(stored, _)| Arc::ptr_eq(stored, connection))
        {
            current.take();
        }
        true
    }
}

#[cfg(test)]
#[path = "idle_tests.rs"]
mod tests;
