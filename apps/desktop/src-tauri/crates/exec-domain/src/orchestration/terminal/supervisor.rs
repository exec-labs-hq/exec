use std::sync::Arc;

use crate::store::Store;

use super::classifier::{classify, settlement_from_exit};
use super::types::{Activity, ScreenTail};

/// Supervises one terminal worker attempt: output in, durable facts out.
///
/// Owned by whatever drives the PTY. It holds only the small rolling screen and
/// the last state it wrote, so it can skip redundant store writes and avoid
/// waking anyone on a no-op transition.
pub struct Supervisor {
    store: Arc<Store>,
    worker_id: String,
    generation: i64,
    harness_id: String,
    screen: ScreenTail,
    last: Option<Activity>,
}

impl Supervisor {
    pub fn new(store: Arc<Store>, worker_id: String, generation: i64, harness_id: String) -> Self {
        Self {
            store,
            worker_id,
            generation,
            harness_id,
            screen: ScreenTail::default(),
            last: None,
        }
    }

    /// Feed a chunk of the worker's output. Returns true when the observable
    /// state changed, so the caller can notify exactly on real transitions.
    pub fn on_output(&mut self, chunk: &str, now_ms: i64) -> bool {
        self.screen.push(chunk);
        let Some(activity) = classify(&self.harness_id, self.screen.view()) else {
            return false;
        };
        if self.last == Some(activity) {
            return false;
        }
        match self.store.record_terminal_activity(
            &self.worker_id,
            self.generation,
            activity.as_str(),
            now_ms,
        ) {
            Ok(changed) => {
                self.last = Some(activity);
                changed
            }
            Err(_) => false,
        }
    }

    /// Settle the attempt from the process exit code. Returns true when this
    /// call settled it (false when it was already settled by a stop or retry).
    pub fn on_exit(&self, code: Option<i32>, now_ms: i64) -> bool {
        let (state, failure_code) = settlement_from_exit(code);
        self.store
            .settle_worker_attempt(
                &self.worker_id,
                self.generation,
                state,
                failure_code,
                now_ms,
            )
            .unwrap_or(false)
    }
}
