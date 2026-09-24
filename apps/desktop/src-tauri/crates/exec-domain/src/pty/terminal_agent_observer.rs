//! Board supervision for interactive terminal agents.
//!
//! This observes one user-launched terminal agent's private output and derives
//! its board phase from real, positive signals: a busy or prompt marker, an idle
//! composer, and finally a real process exit. It writes nothing speculative, and
//! it never guesses "done" from silence.
//!
//! It is deliberately not the managed [`Supervisor`](crate::orchestration::terminal::Supervisor):
//! a user-driven agent has no delegation, no write lease, and no mailbox, and the
//! person is present at the terminal. The reusable leaf primitives (screen tail,
//! classifier, exit settlement) are shared; the lifecycle policy is not.

use std::sync::Arc;

use crate::event_sink::EventSink;
use crate::orchestration::events::notify_goal_run_changed;
use crate::orchestration::terminal::{classify, settlement_from_exit, Activity, ScreenTail};
use crate::store::Store;

use super::PtyObserver;

pub struct TerminalAgentObserver {
    store: Arc<Store>,
    events: Arc<dyn EventSink>,
    user_id: String,
    thread_id: String,
    terminal_slot_id: String,
    harness_id: String,
    screen: ScreenTail,
    last_phase: Option<&'static str>,
    // A terminal whose board projection can no longer be written stops trying,
    // rather than hammering a failing database on every output chunk. The live
    // session keeps running: for a user-present agent, a stale card is a far
    // better failure than killing the work in front of them.
    tracking_disabled: bool,
}

impl TerminalAgentObserver {
    pub fn new(
        store: Arc<Store>,
        events: Arc<dyn EventSink>,
        user_id: String,
        thread_id: String,
        terminal_slot_id: String,
        harness_id: String,
    ) -> Self {
        Self {
            store,
            events,
            user_id,
            thread_id,
            terminal_slot_id,
            harness_id,
            screen: ScreenTail::default(),
            last_phase: None,
            tracking_disabled: false,
        }
    }

    /// Apply one phase transition and emit exactly one board event when the Run
    /// actually moved. A persistence failure disables further tracking without
    /// disturbing the live session.
    fn transition(&mut self, phase: &'static str, outcome: Option<&str>, now_ms: i64) {
        if self.tracking_disabled || self.last_phase == Some(phase) {
            return;
        }
        match self.store.update_terminal_run_phase(
            &self.user_id,
            &self.thread_id,
            &self.terminal_slot_id,
            phase,
            outcome,
            now_ms,
        ) {
            Ok(changed) => {
                self.last_phase = Some(phase);
                if let Some(run_id) = changed {
                    notify_goal_run_changed(self.events.as_ref(), &run_id);
                }
            }
            Err(_) => self.tracking_disabled = true,
        }
    }
}

impl PtyObserver for TerminalAgentObserver {
    fn on_output(&mut self, output: &str, observed_at_ms: i64) {
        if self.tracking_disabled {
            return;
        }
        self.screen.push(output);
        // `None` means the output does not positively prove idle or a prompt, so
        // the last observed phase stands rather than being downgraded on silence.
        let Some(activity) = classify(&self.harness_id, self.screen.view()) else {
            return;
        };
        // Idle is turn-complete at an empty composer, not settled: the session is
        // alive and awaiting the person's next instruction, so it belongs in the
        // same "needs you" lane as an explicit prompt. Only a real exit settles.
        let phase = match activity {
            Activity::Working => "running",
            Activity::WaitingInput | Activity::Idle => "needs_human",
        };
        self.transition(phase, None, observed_at_ms);
    }

    fn on_exit(&mut self, exit_code: Option<i32>, observed_at_ms: i64) {
        let (state, _) = settlement_from_exit(exit_code);
        // The exit settlement vocabulary maps directly onto a Run outcome, so a
        // clean quit reads as "stopped" and a crash as "failed" - never a guessed
        // success. Both land the card out of the live lanes truthfully.
        let outcome = match state {
            "stopped" => "stopped",
            _ => "failed",
        };
        self.transition("settled", Some(outcome), observed_at_ms);
    }
}
