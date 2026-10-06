//! A Run whose agent ended its turn without reporting.
//!
//! The agent is reminded twice. When it still has not reported, the Run ends by
//! itself and counts as one stall. Two stalls in a row stop the pursuit, so an
//! agent that never reports cannot spend a whole budget saying nothing.

use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::child_gate::{close_if_idle, Outstanding};
use super::super::runs::RunTrigger;
use super::super::{db_error, Store};
use super::continuation::{admit_next_run, check_can_continue, CannotContinue, Settled};
use super::events::append_event;
use super::pause::pause_run;
use super::report_settle::settle;
use crate::loops::failure::{PauseCode, PauseFacts};

const NO_REPORT_SUMMARY: &str = "The previous Run ended without a report.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UnreportedOutcome {
    /// The Run ended and the next Run of the pursuit was admitted.
    Continued { next_run_id: String },
    /// The pursuit stopped and a person is told.
    Paused { code: PauseCode },
    /// Child work is still running. Nothing changed.
    Outstanding(Outstanding),
    /// The Run is not a live Loop Run of this person, or already reported.
    NotLive,
}

impl Store {
    /// Count one reminder, only while `expected` reminders have been sent, so two
    /// passes cannot both claim the same one.
    pub fn record_reminder(
        &self,
        run_id: &str,
        expected: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE runs SET reminder_count=reminder_count+1,updated_at_ms=?3
                 WHERE id=?1 AND reminder_count=?2 AND phase='running' AND verdict IS NULL",
                params![run_id, expected, now_ms],
            )
            .map_err(db_error)?;
        if changed == 1 {
            append_event(
                &transaction,
                run_id,
                "reminder",
                None,
                "Asked the agent to report.",
                now_ms,
            )?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(changed == 1)
    }

    /// End a Run that never reported, after its reminders.
    pub fn settle_unreported(
        &self,
        user_id: &str,
        run_id: &str,
        home: Option<&str>,
        now_ms: i64,
    ) -> Result<UnreportedOutcome, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let outcome = settle_within(&transaction, user_id, run_id, home, now_ms)?;
        if matches!(
            outcome,
            UnreportedOutcome::Continued { .. } | UnreportedOutcome::Paused { .. }
        ) {
            transaction.commit().map_err(db_error)?;
        }
        Ok(outcome)
    }
}

struct Facts {
    loop_id: String,
    pursuit_id: String,
    thread_id: Option<String>,
    trigger: String,
    scheduled_for_ms: Option<i64>,
    deadline_at_ms: Option<i64>,
    /// The previous Run of this pursuit also ended without a verdict.
    previous_also_unreported: bool,
}

fn settle_within(
    transaction: &Transaction<'_>,
    user_id: &str,
    run_id: &str,
    home: Option<&str>,
    now_ms: i64,
) -> Result<UnreportedOutcome, String> {
    let facts: Option<Facts> = transaction
        .query_row(
            "SELECT run.loop_id,run.pursuit_id,run.thread_id,run.trigger,run.scheduled_for_ms,
                    run.pursuit_deadline_at_ms,
                    CASE WHEN run.resumes_pursuit_id IS NOT NULL THEN 0
                         ELSE COALESCE((SELECT previous.verdict IS NULL FROM runs AS previous
                                        WHERE previous.id=run.previous_run_id),0) END
             FROM runs AS run
             WHERE run.id=?1 AND run.user_id=?2 AND run.loop_id IS NOT NULL
               AND run.pursuit_id IS NOT NULL AND run.phase='running' AND run.verdict IS NULL",
            params![run_id, user_id],
            |row| {
                Ok(Facts {
                    loop_id: row.get(0)?,
                    pursuit_id: row.get(1)?,
                    thread_id: row.get(2)?,
                    trigger: row.get(3)?,
                    scheduled_for_ms: row.get(4)?,
                    deadline_at_ms: row.get(5)?,
                    previous_also_unreported: row.get::<_, i64>(6)? == 1,
                })
            },
        )
        .optional()
        .map_err(db_error)?;
    let Some(facts) = facts else {
        return Ok(UnreportedOutcome::NotLive);
    };
    if let Err(outstanding) = close_if_idle(transaction, run_id, now_ms)? {
        return Ok(UnreportedOutcome::Outstanding(outstanding));
    }
    let pause = |code: PauseCode| -> Result<UnreportedOutcome, String> {
        pause_run(
            transaction,
            user_id,
            run_id,
            code,
            &PauseFacts::default(),
            home,
            now_ms,
        )?;
        Ok(UnreportedOutcome::Paused { code })
    };
    append_event(
        transaction,
        run_id,
        "no_report",
        None,
        "The agent ended its turn without reporting.",
        now_ms,
    )?;
    if facts.previous_also_unreported {
        return pause(PauseCode::NoReport);
    }
    let (Some(thread_id), Some(deadline)) = (facts.thread_id.as_deref(), facts.deadline_at_ms)
    else {
        return pause(PauseCode::InternalError);
    };
    let settled = Settled {
        run_id,
        loop_id: &facts.loop_id,
        user_id,
        pursuit_id: &facts.pursuit_id,
        thread_id,
        trigger: RunTrigger::parse(&facts.trigger)?,
        scheduled_for_ms: facts.scheduled_for_ms,
        deadline_at_ms: deadline,
        summary: NO_REPORT_SUMMARY,
        now_ms,
    };
    match check_can_continue(transaction, &settled)? {
        Ok(()) => {
            settle(transaction, run_id, now_ms, true)?;
            let next = admit_next_run(transaction, &settled)?;
            Ok(UnreportedOutcome::Continued {
                next_run_id: next.id,
            })
        }
        Err(CannotContinue::RunLimit) => pause(PauseCode::RunLimit),
        Err(CannotContinue::TimeLimit) => pause(PauseCode::TimeLimit),
        Err(CannotContinue::Unavailable) => pause(PauseCode::RepositoryUnavailable),
    }
}
