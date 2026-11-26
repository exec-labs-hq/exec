//! The engine's passes, in the order they run every second.

use std::sync::Arc;

use exec_domain::event_sink::{emit, EventScope, EventSink};
use exec_domain::orchestration::events::notify_loop_run_changed;
use exec_domain::sessions::effects::SessionEffects;
use exec_domain::sessions::service::SessionService;
use exec_domain::store::Store;
use exec_domain::Clock;

/// The owner name on every job the engine claims.
pub(super) const ENGINE_ID: &str = "loop-engine";
/// Starts the engine prepares at once, across all people.
pub(super) const MAX_PREPARING: usize = 3;
/// Runs one pass looks at per step, so no pass holds the thread for long.
pub(super) const ITEMS_PER_PASS: i64 = 20;

pub(super) struct Engine {
    pub(super) store: Arc<Store>,
    pub(super) health_cursor: std::sync::Mutex<super::health_cursor::HealthCursor>,
    pub(super) archive: Arc<dyn super::achieved_archive::ArchiveEffects>,
    pub(super) sessions: Arc<SessionService>,
    /// Sends the reminder into a session that already exists.
    pub(super) effects: Arc<dyn SessionEffects>,
    pub(super) events: Arc<dyn EventSink>,
    pub(super) clock: Arc<dyn Clock>,
    /// For hiding the home folder in text shown to a person.
    pub(super) home: Option<String>,
}

/// The idempotency key of one start attempt of one Run.
pub(super) fn start_key(run_id: &str, attempt: i64) -> String {
    format!("loop-run:{run_id}:{attempt}")
}

impl Engine {
    pub(super) fn now_ms(&self) -> i64 {
        self.clock.now_millis()
    }

    /// One pass. Each step reads durable state and does bounded work, so a
    /// failure in one never stops the others and any pass can be repeated.
    #[cfg(test)]
    pub(super) fn pass(&self) {
        if let Err(error) = self.pass_checked() {
            self.log("pass_failed", "", &error);
        }
    }

    /// Run every step even if another failed, then return one whole-pass result.
    pub(super) fn pass_checked(&self) -> Result<(), String> {
        let mut failure = None;
        for result in [
            self.expire_checked(),
            self.claim_checked(),
            self.bind_checked(),
            self.close_settled_checked(),
            self.cancel_orphans_checked(),
        ] {
            Self::record_error(&mut failure, result);
        }
        Self::step_result(failure)
    }
    pub(super) fn record_error<T>(failure: &mut Option<String>, result: Result<T, String>) {
        if let Err(error) = result {
            failure.get_or_insert(error);
        }
    }
    pub(super) fn step_result(failure: Option<String>) -> Result<(), String> {
        failure.map_or(Ok(()), Err)
    }

    /// Tell every open screen that a Run changed.
    pub(super) fn changed(&self, run_id: &str) {
        notify_loop_run_changed(self.events.as_ref(), run_id);
        emit(
            self.events.as_ref(),
            EventScope::Everyone,
            "exec://loops-changed",
            (),
        );
    }

    pub(super) fn log(&self, action: &str, run_id: &str, detail: &str) {
        if action.contains("failed") {
            tracing::warn!(target: "loops", action, run_id, detail, "loop engine event");
        } else {
            tracing::info!(target: "loops", action, run_id, detail, "loop engine event");
        }
    }
}
