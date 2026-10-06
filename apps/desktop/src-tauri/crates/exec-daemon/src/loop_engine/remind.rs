//! Nudging an agent that ended its turn without reporting.
//!
//! An agent ending its turn is not a goal achieved, and Exec cannot tell the
//! two apart without a report. The agent is asked twice. Then the Run ends by
//! itself, and two such Runs in a row stop the pursuit.

use exec_domain::loops::brief::REMINDER;
use exec_domain::loops::failure::PauseFacts;
use exec_domain::loops::verdict::MAX_REMINDERS;
use exec_domain::sessions::worker::CancelToken;
use exec_domain::store::loops::{AwaitingReport, UnreportedOutcome};

use super::engine::{Engine, ITEMS_PER_PASS};

impl Engine {
    /// Remind or end every Run whose agent is idle without a report.
    ///
    /// This sends into a live session and may wait on it, so it runs on its own
    /// thread and never delays the passes that start and end Runs.
    #[cfg(test)]
    pub(super) fn remind(&self) {
        if let Err(error) = self.remind_checked() {
            self.log("remind_check_failed", "", &error);
        }
    }

    pub(super) fn remind_checked(&self) -> Result<(), String> {
        let Some(account) = self
            .effects
            .current_account()
            .map_err(|_| "Active account unavailable.".to_string())?
        else {
            return Ok(());
        };
        let waiting = self
            .store
            .runs_awaiting_report_for_user(&account.user_id, ITEMS_PER_PASS)?;
        let mut failure = None;
        for run in waiting {
            match self.effects.validate(&account) {
                Ok(()) => {}
                Err(exec_domain::auth_session::AccountError::Unavailable) => {
                    return Err("Active account unavailable.".into())
                }
                Err(_) => return Ok(()),
            }
            match self.store.run_children(&run.run_id) {
                Ok(children) if !children.is_idle() => continue,
                Ok(_) => {}
                Err(error) => {
                    failure = Some(error);
                    continue;
                }
            }
            if run.reminders_sent < MAX_REMINDERS {
                if let Err(error) = self.send_reminder(&run) {
                    failure = Some(error);
                }
            } else if let Err(error) = self.end_unreported(&run) {
                failure = Some(error);
            }
        }
        failure.map_or(Ok(()), Err)
    }

    fn send_reminder(&self, run: &AwaitingReport) -> Result<(), String> {
        let lease = self
            .effects
            .require(&run.user_id)
            .map_err(|_| "Active account unavailable.".to_string())?;
        // Consume the bounded reminder before vendor admission. An uncertain
        // submission pauses the pursuit and is never blindly retried.
        if !self
            .store
            .record_reminder(&run.run_id, run.reminders_sent, self.now_ms())?
        {
            return Ok(());
        }
        self.effects
            .validate(&lease)
            .map_err(|_| "Active account changed.".to_string())?;
        let sent = self.effects.send_prompt(
            &run.user_id,
            &run.conversation_id,
            REMINDER,
            None,
            &CancelToken::default(),
        );
        if let Err(failure) = sent {
            let outcome = self.store.pause_pursuit(
                &run.user_id,
                &run.run_id,
                failure.code,
                &PauseFacts {
                    error: Some(failure.detail),
                    ..PauseFacts::default()
                },
                self.home.as_deref(),
                self.now_ms(),
            )?;
            if outcome.newly_paused {
                self.store.cancel_run_children(&run.run_id)?;
                self.changed(&run.run_id);
            }
            self.log("remind_paused", &run.run_id, failure.code.as_str());
        } else {
            self.log(
                "remind",
                &run.run_id,
                &format!("sent={}", run.reminders_sent + 1),
            );
            self.changed(&run.run_id);
        }
        Ok(())
    }

    fn end_unreported(&self, run: &AwaitingReport) -> Result<(), String> {
        match self.store.settle_unreported(
            &run.user_id,
            &run.run_id,
            self.home.as_deref(),
            self.now_ms(),
        )? {
            UnreportedOutcome::Continued { next_run_id } => {
                self.log("no_report", &run.run_id, &format!("next={next_run_id}"));
                self.changed(&run.run_id);
            }
            UnreportedOutcome::Paused { code } => {
                self.log(
                    "no_report",
                    &run.run_id,
                    &format!("paused={}", code.as_str()),
                );
                self.store.cancel_run_children(&run.run_id)?;
                self.changed(&run.run_id);
            }
            UnreportedOutcome::Outstanding(_) | UnreportedOutcome::NotLive => {}
        }
        Ok(())
    }
}
