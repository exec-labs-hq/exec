//! `loop_report`: the one place a Loop Run settles by its own word.
//!
//! One immediate transaction decides everything: that the Run is live, that no
//! child work can still start or run under it, what the plan says, the verdict,
//! the settlement, the next Run, and the inbox row. A crash leaves all of it or
//! none of it, and the agent never has to be trusted to finish a second step.

use rusqlite::{params, Transaction, TransactionBehavior};

use super::super::child_gate::close_if_idle;
use super::super::runs::RunTrigger;
use super::super::{db_error, Store};
use super::continuation::{admit_next_run, check_can_continue, CannotContinue, Settled};
use super::events::append_event;
use super::pause::pause_run;
use super::report_settle::{
    load, next_run_of, next_step, notify_ready, open_plan_items, settle, Facts,
};
use super::report_types::{Accepted, NextStep, ReportOutcome, ReportRequest, ReportedRun};
use crate::loops::failure::{PauseCode, PauseFacts};
use crate::loops::verdict::{Verdict, MAX_REPORT_BYTES, MAX_SUMMARY_BYTES};
use crate::runs::RunPhase;

impl Store {
    pub fn report_loop_run(&self, request: &ReportRequest<'_>) -> Result<ReportOutcome, String> {
        if request.summary.trim().is_empty() || request.summary.len() > MAX_SUMMARY_BYTES {
            return Ok(ReportOutcome::Invalid(
                "The summary must be 1 to 4096 bytes.",
            ));
        }
        if request
            .report
            .is_some_and(|text| text.trim().is_empty() || text.len() > MAX_REPORT_BYTES)
        {
            return Ok(ReportOutcome::Invalid(
                "The report must be at most 65536 bytes.",
            ));
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let outcome = report_within(&transaction, request)?;
        // Anything but an accepted report changed nothing, so it is rolled back.
        if matches!(outcome, ReportOutcome::Accepted(_)) {
            transaction.commit().map_err(db_error)?;
        }
        Ok(outcome)
    }
}

fn report_within(
    transaction: &Transaction<'_>,
    request: &ReportRequest<'_>,
) -> Result<ReportOutcome, String> {
    let Some(facts) = load(transaction, request)? else {
        return Ok(ReportOutcome::NotLive);
    };
    let reported = ReportedRun {
        run_id: request.run_id.to_string(),
        loop_id: facts.loop_id.clone(),
        pursuit_id: facts.pursuit_id.clone(),
        thread_id: facts.thread_id.clone(),
        conversation_id: facts.conversation_id.clone(),
        continues_as: None,
        archive_workspace: false,
    };
    if let Some(earlier) = facts.verdict.as_deref().and_then(Verdict::parse) {
        if earlier != request.status {
            return Ok(ReportOutcome::AlreadyReported(earlier));
        }
        let continues_as = next_run_of(transaction, request.run_id)?;
        return Ok(ReportOutcome::Accepted(Accepted {
            status: earlier,
            next: next_step(earlier, continues_as.is_some()),
            replay: true,
            run: ReportedRun {
                continues_as,
                ..reported
            },
        }));
    }
    if facts.phase == RunPhase::Settled.as_str() {
        return Ok(ReportOutcome::NotLive);
    }
    if request.status == Verdict::Achieved
        && (facts.plan_policy == "agent" || facts.plan_ref.is_some())
    {
        match open_plan_items(transaction, request, &facts)? {
            Ok(Some((done, total))) => return Ok(ReportOutcome::PlanOpen { done, total }),
            Err(()) => return Ok(ReportOutcome::PlanUnavailable),
            Ok(None) => {}
        }
    }
    if let Err(outstanding) = close_if_idle(transaction, request.run_id, request.now_ms)? {
        return Ok(ReportOutcome::Outstanding(outstanding));
    }
    if let Some(body) = request.report {
        transaction
            .execute(
                "INSERT INTO loop_run_reports(run_id,markdown,created_at_ms) VALUES(?1,?2,?3)
                 ON CONFLICT(run_id) DO NOTHING",
                params![request.run_id, body, request.now_ms],
            )
            .map_err(db_error)?;
    }
    transaction
        .execute(
            "UPDATE runs SET verdict=?2,verdict_summary=?3,verdict_at_ms=?4 WHERE id=?1",
            params![
                request.run_id,
                request.status.as_str(),
                request.summary.trim(),
                request.now_ms
            ],
        )
        .map_err(db_error)?;
    append_event(
        transaction,
        request.run_id,
        "report",
        Some(request.status.as_str()),
        request.summary.trim(),
        request.now_ms,
    )?;
    let mut run = reported;
    let next = match request.status {
        Verdict::Achieved => {
            settle(transaction, request.run_id, request.now_ms, false)?;
            if facts.unscheduled {
                transaction
                    .execute(
                        "UPDATE loops SET completed_at_ms=?2,version=version+1,updated_at_ms=?2 WHERE id=?1",
                        params![facts.loop_id, request.now_ms],
                    )
                    .map_err(db_error)?;
            }
            notify_ready(transaction, request, &facts)?;
            run.archive_workspace = facts.delete_workspace;
            NextStep::Stop
        }
        Verdict::Continue => continue_pursuit(transaction, request, &facts, &mut run)?,
        Verdict::Blocked => {
            let pause_facts = PauseFacts {
                error: Some(request.summary.trim().to_string()),
                ..PauseFacts::default()
            };
            pause_run(
                transaction,
                request.user_id,
                request.run_id,
                PauseCode::Blocked,
                &pause_facts,
                request.home,
                request.now_ms,
            )?;
            NextStep::WaitForPerson
        }
    };
    Ok(ReportOutcome::Accepted(Accepted {
        status: request.status,
        next,
        replay: false,
        run,
    }))
}

fn continue_pursuit(
    transaction: &Transaction<'_>,
    request: &ReportRequest<'_>,
    facts: &Facts,
    run: &mut ReportedRun,
) -> Result<NextStep, String> {
    let (Some(thread_id), Some(deadline)) = (facts.thread_id.as_deref(), facts.deadline_at_ms)
    else {
        return pause_for(transaction, request, PauseCode::InternalError);
    };
    let trigger = RunTrigger::parse(&facts.trigger)?;
    let settled = Settled {
        run_id: request.run_id,
        loop_id: &facts.loop_id,
        user_id: request.user_id,
        pursuit_id: &facts.pursuit_id,
        thread_id,
        trigger,
        scheduled_for_ms: facts.scheduled_for_ms,
        deadline_at_ms: deadline,
        summary: request.summary.trim(),
        now_ms: request.now_ms,
    };
    // Checked before settling, so a limit that stops the pursuit settles the
    // Run through the pause and not twice. A Loop has one live Run at a time,
    // so the next Run is admitted only once this one has settled.
    match check_can_continue(transaction, &settled)? {
        Ok(()) => {
            settle(transaction, request.run_id, request.now_ms, true)?;
            run.continues_as = Some(admit_next_run(transaction, &settled)?.id);
            Ok(NextStep::Stop)
        }
        Err(CannotContinue::RunLimit) => pause_for(transaction, request, PauseCode::RunLimit),
        Err(CannotContinue::TimeLimit) => pause_for(transaction, request, PauseCode::TimeLimit),
        Err(CannotContinue::Unavailable) => {
            pause_for(transaction, request, PauseCode::RepositoryUnavailable)
        }
    }
}

fn pause_for(
    transaction: &Transaction<'_>,
    request: &ReportRequest<'_>,
    code: PauseCode,
) -> Result<NextStep, String> {
    let facts = PauseFacts {
        subject: Some("time".to_string()),
        ..PauseFacts::default()
    };
    pause_run(
        transaction,
        request.user_id,
        request.run_id,
        code,
        &facts,
        request.home,
        request.now_ms,
    )?;
    Ok(NextStep::WaitForPerson)
}
