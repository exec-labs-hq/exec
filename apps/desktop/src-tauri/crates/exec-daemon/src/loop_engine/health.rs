//! Periodic session and workspace observations use the same durable pause funnel.
use super::engine::{Engine, ITEMS_PER_PASS};
use exec_domain::auth_session::{AccountError, AccountLease, AuthSessionPort};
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
        self.health_with_account(exists, self.effects.as_ref())
    }
    pub(super) fn health_with_account(
        &self,
        exists: impl Fn(&str) -> bool,
        accounts: &dyn AuthSessionPort,
    ) -> Result<(), String> {
        let account = accounts
            .current_account()
            .map_err(|_| "Active account unavailable.".to_string())?;
        let Some(account) = account else {
            self.health_cursor
                .lock()
                .map_err(|_| "Loop observation unavailable.".to_string())?
                .reset();
            return Ok(());
        };
        let after = self
            .health_cursor
            .lock()
            .map_err(|_| "Loop observation unavailable.".to_string())?
            .begin(&account);
        let runs = self.store.running_run_health_for_user(
            &account.user_id,
            after.as_ref(),
            ITEMS_PER_PASS,
        )?;
        self.health_cursor
            .lock()
            .map_err(|_| "Loop observation unavailable.".to_string())?
            .advance(
                &account,
                runs.last().map(|(_, cursor)| cursor.clone()),
                runs.len() < ITEMS_PER_PASS as usize,
            );
        let mut failure = None;
        for (run, _) in runs {
            let step = (|| {
                if !current(accounts, &account)? {
                    return Ok(());
                }
                let Some(code) = observed(&run, self.now_ms() / 1000, &exists) else {
                    return Ok(());
                };
                let facts = PauseFacts {
                    agent: Some(harness_display_name(&run.harness_id).into()),
                    error: run.last_error,
                    ..PauseFacts::default()
                };
                if !current(accounts, &account)? {
                    return Ok(());
                }
                let outcome = self.store.pause_pursuit(
                    &run.user_id,
                    &run.run_id,
                    code,
                    &facts,
                    self.home.as_deref(),
                    self.now_ms(),
                )?;
                if outcome.newly_paused {
                    if !current(accounts, &account)? {
                        return Ok(());
                    }
                    self.sessions
                        .agent_stop(&run.user_id, StopTarget::Conversation(&run.conversation_id))?;
                    if !current(accounts, &account)? {
                        return Ok(());
                    }
                    self.store.cancel_run_children(&run.run_id)?;
                    self.log("health_pause", &run.run_id, code.as_str());
                    self.changed(&run.run_id);
                }
                Ok(())
            })();
            Self::record_error(&mut failure, step);
        }
        Self::step_result(failure)
    }
}
fn current(accounts: &dyn AuthSessionPort, account: &AccountLease) -> Result<bool, String> {
    match accounts.validate(account) {
        Ok(()) => Ok(true),
        Err(AccountError::Unavailable) => Err("Active account unavailable.".into()),
        Err(_) => Ok(false),
    }
}
