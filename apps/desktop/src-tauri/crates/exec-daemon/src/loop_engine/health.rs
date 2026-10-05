//! Periodic session and workspace observations use the same durable pause funnel.
use super::engine::{Engine, ITEMS_PER_PASS};
use exec_domain::loops::failure::{PauseCode, PauseFacts};
use exec_domain::loops::failure_classify::classify_agent_error;
use exec_domain::sessions::requirements::harness_display_name;
use exec_domain::store::loops::RunHealth;
use exec_domain::store::sessions::StopTarget;
use std::path::Path;

const STALL_SECONDS: i64 = 30 * 60;

fn observed(run: &RunHealth, now_s: i64, exists: &impl Fn(&str) -> bool) -> Option<PauseCode> {
    if run.thread_state.as_deref() != Some("active")
        || !run.worktree_path.as_deref().is_some_and(exists)
    {
        return Some(PauseCode::WorkspaceRemoved);
    }
    if run.conversation_state == "closed" {
        return Some(PauseCode::SessionClosed);
    }
    if run.last_turn_state.as_deref() == Some("failed") {
        return Some(classify_agent_error(
            run.last_error.as_deref().unwrap_or_default(),
        ));
    }
    if run.conversation_state == "failed" {
        return Some(PauseCode::AgentCrashed);
    }
    if run.turn_in_flight && run.conversation_state == "waiting" {
        return Some(PauseCode::AgentWaitingForPerson);
    }
    if run.turn_in_flight && now_s.saturating_sub(run.last_activity_s) >= STALL_SECONDS {
        return Some(PauseCode::AgentStalled);
    }
    None
}

impl Engine {
    pub(super) fn health(&self) -> Result<(), String> {
        self.health_with(|path| Path::new(path).is_dir())
    }

    pub(super) fn health_with(&self, exists: impl Fn(&str) -> bool) -> Result<(), String> {
        for run in self.store.running_run_health(ITEMS_PER_PASS)? {
            let Some(code) = observed(&run, self.now_ms() / 1000, &exists) else {
                continue;
            };
            let facts = PauseFacts {
                agent: Some(harness_display_name(&run.harness_id).to_string()),
                error: run.last_error,
                ..PauseFacts::default()
            };
            let outcome = self.store.pause_pursuit(
                &run.user_id,
                &run.run_id,
                code,
                &facts,
                self.home.as_deref(),
                self.now_ms(),
            )?;
            if outcome.newly_paused {
                self.sessions
                    .agent_stop(&run.user_id, StopTarget::Conversation(&run.conversation_id))?;
                self.store.cancel_run_children(&run.run_id)?;
                self.log("health_pause", &run.run_id, code.as_str());
                self.changed(&run.run_id);
            }
        }
        Ok(())
    }
}
