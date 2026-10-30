use std::sync::Arc;
use std::time::Duration;

use crate::harness_host::deadlines;
use crate::store::Store;

use super::classifier::{classify, extract_fallback_summary, settlement_from_exit};
use super::runtime::TerminalRuntimePublisher;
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
    runtime: TerminalRuntimePublisher,
    screen: ScreenTail,
    last: Option<Activity>,
    started_at_ms: i64,
    last_progress_at_ms: i64,
    waiting_for_input: bool,
    idle_since_ms: Option<i64>,
    settled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminalWatchdogOutcome {
    Pending,
    PromptReturned,
    IdleTimeout,
    CeilingTimeout,
    PersistenceFailed,
    AlreadySettled,
}

impl Supervisor {
    pub(crate) fn with_started_at(
        store: Arc<Store>,
        worker_id: String,
        generation: i64,
        harness_id: String,
        thread_id: String,
        started_at_ms: i64,
    ) -> Self {
        Self {
            runtime: TerminalRuntimePublisher::new(
                store.clone(),
                worker_id.clone(),
                generation,
                thread_id,
                harness_id.clone(),
            ),
            store,
            worker_id,
            generation,
            harness_id,
            screen: ScreenTail::default(),
            last: None,
            started_at_ms,
            last_progress_at_ms: started_at_ms,
            waiting_for_input: false,
            idle_since_ms: None,
            settled: false,
        }
    }

    /// Record the PTY worker's typed start before any output can be projected.
    pub fn on_started(&mut self, now_ms: i64) -> Result<bool, String> {
        self.runtime.started(now_ms)
    }

    /// Feed a chunk of the worker's output. Returns true when the observable
    /// state changed, so the caller can notify exactly on real transitions.
    pub fn on_output(&mut self, chunk: &str, now_ms: i64) -> Result<bool, String> {
        if self.settled {
            return Ok(false);
        }
        self.runtime.output(chunk.len(), now_ms)?;
        self.screen.push(chunk);
        self.last_progress_at_ms = now_ms;
        let Some(activity) = classify(&self.harness_id, self.screen.view()) else {
            self.waiting_for_input = false;
            self.idle_since_ms = None;
            return Ok(false);
        };
        self.waiting_for_input = activity == Activity::WaitingInput;
        self.idle_since_ms = (activity == Activity::Idle).then_some(now_ms);
        if self.last == Some(activity) {
            return Ok(false);
        }
        match self.store.record_terminal_activity(
            &self.worker_id,
            self.generation,
            activity.as_str(),
            now_ms,
        ) {
            Ok(changed) => {
                self.last = Some(activity);
                Ok(changed)
            }
            Err(error) => Err(error),
        }
    }

    /// Persist the observed exit without competing with the canonical lifecycle owner.
    pub fn observe_exit(&mut self, code: Option<i32>, now_ms: i64) -> Result<bool, String> {
        self.runtime.observe_exit(code, now_ms)
    }

    /// Settle the attempt from the process exit code. Returns true when this
    /// call settled it (false when it was already settled by a stop or retry).
    pub fn on_exit(&mut self, code: Option<i32>, now_ms: i64) -> bool {
        if self.settled {
            return false;
        }
        let (state, failure_code) = settlement_from_exit(code);
        match self.settle(state, failure_code, now_ms) {
            Ok(changed) => changed,
            // The process has already exited. Do not let any late output or
            // duplicate exit keep this local supervisor alive; startup
            // reconciliation owns the remaining durable recovery.
            Err(_) => {
                self.settled = true;
                false
            }
        }
    }

    /// Advance the bounded terminal-worker lifecycle without guessing at a
    /// vendor's output. A recognised prompt return is an aborted terminal only
    /// after one full shared watchdog tick; any other silent worker fails on
    /// the shared idle or ceiling deadline.
    pub fn watchdog_at(&mut self, now_ms: i64) -> TerminalWatchdogOutcome {
        if self.settled {
            return TerminalWatchdogOutcome::AlreadySettled;
        }
        match self.watchdog_due_at(now_ms) {
            TerminalWatchdogOutcome::PromptReturned => self.settle_watchdog(
                "stopped",
                Some("terminal_prompt_returned"),
                now_ms,
                TerminalWatchdogOutcome::PromptReturned,
            ),
            TerminalWatchdogOutcome::CeilingTimeout => self.settle_watchdog(
                "failed",
                Some("terminal_turn_ceiling"),
                now_ms,
                TerminalWatchdogOutcome::CeilingTimeout,
            ),
            TerminalWatchdogOutcome::IdleTimeout => self.settle_watchdog(
                "failed",
                Some("terminal_idle_timeout"),
                now_ms,
                TerminalWatchdogOutcome::IdleTimeout,
            ),
            outcome => outcome,
        }
    }

    /// Inspect the deadline without releasing the worker's durable authority.
    pub fn watchdog_due_at(&self, now_ms: i64) -> TerminalWatchdogOutcome {
        if self.settled {
            return TerminalWatchdogOutcome::AlreadySettled;
        }
        if self
            .idle_since_ms
            .is_some_and(|at| elapsed(now_ms, at, deadlines::HARNESS_TURN_WATCHDOG_TICK))
        {
            return TerminalWatchdogOutcome::PromptReturned;
        }
        if elapsed(now_ms, self.started_at_ms, deadlines::HARNESS_TURN_CEILING) {
            return TerminalWatchdogOutcome::CeilingTimeout;
        }
        if !self.waiting_for_input
            && elapsed(
                now_ms,
                self.last_progress_at_ms,
                deadlines::HARNESS_TURN_IDLE_TIMEOUT,
            )
        {
            return TerminalWatchdogOutcome::IdleTimeout;
        }
        TerminalWatchdogOutcome::Pending
    }

    fn settle_watchdog(
        &mut self,
        state: &str,
        failure_code: Option<&str>,
        now_ms: i64,
        settled: TerminalWatchdogOutcome,
    ) -> TerminalWatchdogOutcome {
        match self.settle(state, failure_code, now_ms) {
            Ok(true) => settled,
            Ok(false) => TerminalWatchdogOutcome::AlreadySettled,
            // A persistence failure is not a reason to keep the agent process
            // running. The watchdog closes it and boot reconciliation settles
            // the bound attempt if the store becomes available only later.
            Err(_) => {
                self.settled = true;
                TerminalWatchdogOutcome::PersistenceFailed
            }
        }
    }

    fn settle(
        &mut self,
        state: &str,
        failure_code: Option<&str>,
        now_ms: i64,
    ) -> Result<bool, String> {
        let summary = extract_fallback_summary(self.screen.view());
        let changed = self.runtime.settle(
            state,
            failure_code,
            (!summary.is_empty()).then_some(summary.as_str()),
            now_ms,
        )?;
        // A false result means another terminal state already won the
        // generation fence. Either way no subsequent local callback may write
        // a competing terminal state.
        self.settled = true;
        Ok(changed)
    }
}

fn elapsed(now_ms: i64, then_ms: i64, bound: Duration) -> bool {
    let bound_ms: i64 = bound.as_millis().try_into().unwrap_or(i64::MAX);
    now_ms.saturating_sub(then_ms) >= bound_ms
}
