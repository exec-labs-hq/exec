//! `orchestration_stop`: a lead stops or interrupts something below it.

use super::OrchestrationService;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::orchestration::{AgentStop, StopMode, StopState};

impl OrchestrationService {
    /// Stop (or interrupt) `target`, a descendant of the agent behind `conversation_id`.
    ///
    /// The intent is committed first. The teardown then runs in the background, and
    /// the ledger is the record of what is stopping, so a restart finishes it.
    pub fn stop(
        &self,
        conversation_id: &str,
        target: &str,
        mode: StopMode,
        now_ms: i64,
    ) -> Result<AgentStop, ServiceRefusal> {
        let stop = self
            .store
            .orchestration_stop(conversation_id, target, mode, now_ms)?;
        let woken: Vec<&str> = stop.targets.iter().map(|t| t.worker_id.as_str()).collect();
        // A stopped agent parked in a wait learns it is closing at once.
        self.notifier.notify(&woken);
        if stop.state == StopState::Stopping {
            self.ports.runtime.sweep_stops();
        }
        if mode == StopMode::Stop {
            let _ = self.reap_worktrees(now_ms);
        }
        if let Some(peek) = self.store.orchestration_peek(conversation_id)? {
            // Items it cancelled free their places for others.
            self.dispatch(&peek.run_id, now_ms)?;
        }
        Ok(stop)
    }
}
