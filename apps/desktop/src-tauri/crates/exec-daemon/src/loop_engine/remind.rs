//! Nudging an agent that ended its turn without reporting.
//!
//! An agent ending its turn is not a goal achieved, and Exec cannot tell the
//! two apart without a report. The agent is asked twice. Then the Run ends by
//! itself, and two such Runs in a row stop the pursuit.

use exec_domain::loops::brief::REMINDER;
use exec_domain::loops::verdict::MAX_REMINDERS;
use exec_domain::sessions::worker::CancelToken;
use exec_domain::store::loops::{AwaitingReport, UnreportedOutcome};

use super::engine::{Engine, ITEMS_PER_PASS};

impl Engine {
    /// Remind or end every Run whose agent is idle without a report.
    ///
    /// This sends into a live session and may wait on it, so it runs on its own
    /// thread and never delays the passes that start and end Runs.
    pub(super) fn remind(&self) {
        let Ok(waiting) = self.store.runs_awaiting_report(ITEMS_PER_PASS) else {
            return;
        };
        for run in waiting {
            // A worker still running will hand its result back to the parent,
            // so the parent is not nagged while it waits.
            if self
                .store
                .run_children(&run.run_id)
                .is_ok_and(|children| !children.is_idle())
            {
                continue;
            }
            if run.reminders_sent < MAX_REMINDERS {
                self.send_reminder(&run);
            } else {
                self.end_unreported(&run);
            }
        }
    }

    fn send_reminder(&self, run: &AwaitingReport) {
        // Sent before it is counted: a crash in between costs one extra
        // reminder, never a missing one.
        let sent = self.effects.send_prompt(
            &run.user_id,
            &run.conversation_id,
            REMINDER,
            None,
            &CancelToken::default(),
        );
        if let Err(failure) = sent {
            self.log("remind_failed", &run.run_id, &failure.detail);
            return;
        }
        match self
            .store
            .record_reminder(&run.run_id, run.reminders_sent, self.now_ms())
        {
            Ok(_) => {
                self.log(
                    "remind",
                    &run.run_id,
                    &format!("sent={}", run.reminders_sent + 1),
                );
                self.changed(&run.run_id);
            }
            Err(error) => self.log("remind_unrecorded", &run.run_id, &error),
        }
    }

    fn end_unreported(&self, run: &AwaitingReport) {
        match self.store.settle_unreported(
            &run.user_id,
            &run.run_id,
            self.home.as_deref(),
            self.now_ms(),
        ) {
            Ok(UnreportedOutcome::Continued { next_run_id }) => {
                self.log("no_report", &run.run_id, &format!("next={next_run_id}"));
                self.changed(&run.run_id);
            }
            Ok(UnreportedOutcome::Paused { code }) => {
                self.log(
                    "no_report",
                    &run.run_id,
                    &format!("paused={}", code.as_str()),
                );
                let _ = self.store.cancel_run_children(&run.run_id);
                self.changed(&run.run_id);
            }
            Ok(UnreportedOutcome::Outstanding(_) | UnreportedOutcome::NotLive) => {}
            Err(error) => self.log("no_report_failed", &run.run_id, &error),
        }
    }
}
