//! Ending overdue pursuits and sessions, preserving every read/write failure.
use super::engine::{start_key, Engine, ITEMS_PER_PASS};
use exec_domain::loops::failure::{PauseCode, PauseFacts};
use exec_domain::store::sessions::StopTarget;

fn limit_words(seconds: Option<i64>) -> String {
    match seconds {
        Some(seconds) if seconds >= 3600 && seconds % 3600 == 0 => {
            format!("{} hour", seconds / 3600)
        }
        Some(seconds) if seconds >= 60 => format!("{} minute", seconds / 60),
        _ => "time".into(),
    }
}
impl Engine {
    pub(super) fn expire_checked(&self) -> Result<(), String> {
        let now = self.now_ms();
        let overdue = self.store.overdue_pursuit_runs(now, ITEMS_PER_PASS)?;
        let mut failure = None;
        for run in overdue {
            let step = (|| {
                let facts = PauseFacts {
                    subject: Some(limit_words(run.time_limit_seconds)),
                    ..PauseFacts::default()
                };
                let outcome = self.store.pause_pursuit(
                    &run.user_id,
                    &run.run_id,
                    PauseCode::TimeLimit,
                    &facts,
                    self.home.as_deref(),
                    now,
                )?;
                if outcome.newly_paused {
                    self.log("expire", &run.run_id, "");
                    let key = start_key(&run.run_id, run.start_attempt);
                    self.stop_session(&run.user_id, outcome.conversation_id.as_deref(), &key)?;
                    self.store.cancel_run_children(&run.run_id)?;
                    self.changed(&run.run_id);
                }
                Ok(())
            })();
            Self::record_error(&mut failure, step);
        }
        Self::step_result(failure)
    }
    pub(super) fn close_settled_checked(&self) -> Result<(), String> {
        let unclosed = self.store.settled_runs_unclosed(ITEMS_PER_PASS)?;
        let mut failure = None;
        for run in unclosed {
            self.log("unclosed", &run.run_id, "");
            Self::record_error(
                &mut failure,
                self.sessions
                    .agent_stop(&run.user_id, StopTarget::Conversation(&run.conversation_id)),
            );
            Self::record_error(
                &mut failure,
                self.store.cancel_run_children(&run.run_id).map(|_| ()),
            );
        }
        Self::step_result(failure)
    }
    pub(super) fn cancel_orphans_checked(&self) -> Result<(), String> {
        let keys = self.store.overdue_starts(self.now_ms(), ITEMS_PER_PASS)?;
        let mut failure = None;
        for key in keys {
            match self.store.start_request(&key) {
                Ok(Some(request)) => {
                    self.log("orphan", &key, "");
                    Self::record_error(
                        &mut failure,
                        self.sessions
                            .agent_stop(&request.user_id, StopTarget::Request(&key)),
                    );
                }
                Ok(None) => {}
                Err(error) => {
                    failure.get_or_insert(error);
                }
            }
        }
        Self::step_result(failure)
    }
    /// Compatibility for existing fixtures; production supplies consumed marker evidence.
    #[cfg(test)]
    pub(super) fn recover_after_restart(&self) {
        let _ = self.recover_after_restart_with("stopped unexpectedly");
    }
    /// Recovery finishes before any start lane or scheduler is registered.
    /// A DB error prevents startup from advertising that recovery finished.
    pub(super) fn recover_after_restart_with(
        &self,
        previous_exit: &'static str,
    ) -> Result<(), String> {
        self.recover_restart_until(
            previous_exit,
            std::time::Instant::now() + super::restart_recovery::RECOVERY_LIMIT,
        )
    }
    fn stop_session(
        &self,
        user_id: &str,
        conversation: Option<&str>,
        request_key: &str,
    ) -> Result<(), String> {
        let target =
            conversation.map_or(StopTarget::Request(request_key), StopTarget::Conversation);
        self.sessions.agent_stop(user_id, target).map(|_| ())
    }
}
