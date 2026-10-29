//! `orchestration_lease`: take, give up, or read the write lease of the caller's worktree.

use super::OrchestrationService;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::orchestration::{LeaseAction, LeaseState};

impl OrchestrationService {
    pub fn lease(
        &self,
        conversation_id: &str,
        action: LeaseAction,
        now_ms: i64,
    ) -> Result<LeaseState, ServiceRefusal> {
        self.ports.runtime.settle_workers();
        let state = self
            .store
            .orchestration_lease(conversation_id, action, now_ms)?;
        if action == LeaseAction::Release && state.holder.is_none() {
            // A writer that waited for this worktree may start now.
            if let Some(peek) = self.store.orchestration_peek(conversation_id)? {
                self.dispatch(&peek.run_id, now_ms)?;
            }
            self.ports.runtime.wake_engine();
        }
        Ok(state)
    }
}
