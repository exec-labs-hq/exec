//! The steps of settling a Loop Run by its own report, shared by every verdict.

use rusqlite::{params, OptionalExtension, Transaction};

use super::super::db_error;
use super::super::notifications::upsert_within;
use super::report_types::{NextStep, ReportRequest};
use crate::loops::plan_progress::read_progress;
use crate::loops::schedule::notifications::condition_write;
use crate::loops::verdict::Verdict;
use crate::runs::{RunOutcome, RunPhase};
use crate::store::loops::OpenRunCondition;

pub(super) struct Facts {
    pub(super) loop_id: String,
    pub(super) loop_name: String,
    pub(super) organization_id: String,
    pub(super) repository_id: String,
    pub(super) pursuit_id: String,
    pub(super) thread_id: Option<String>,
    pub(super) conversation_id: Option<String>,
    pub(super) phase: String,
    pub(super) verdict: Option<String>,
    pub(super) deadline_at_ms: Option<i64>,
    pub(super) trigger: String,
    pub(super) scheduled_for_ms: Option<i64>,
    pub(super) plan_policy: String,
    pub(super) delete_workspace: bool,
    pub(super) unscheduled: bool,
}

pub(super) fn load(
    transaction: &Transaction<'_>,
    request: &ReportRequest<'_>,
) -> Result<Option<Facts>, String> {
    transaction
        .query_row(
            "SELECT lp.id,lp.name,run.organization_id,run.repository_id,run.pursuit_id,run.thread_id,
                    run.parent_conversation_id,run.phase,run.verdict,run.pursuit_deadline_at_ms,
                    run.trigger,run.scheduled_for_ms,lp.plan_policy,lp.delete_workspace_on_achieved,
                    lp.schedule_json IS NULL
             FROM runs AS run JOIN loops AS lp ON lp.id=run.loop_id
             WHERE run.id=?1 AND run.user_id=?2 AND run.pursuit_id IS NOT NULL",
            params![request.run_id, request.user_id],
            |row| {
                Ok(Facts {
                    loop_id: row.get(0)?,
                    loop_name: row.get(1)?,
                    organization_id: row.get(2)?,
                    repository_id: row.get(3)?,
                    pursuit_id: row.get(4)?,
                    thread_id: row.get(5)?,
                    conversation_id: row.get(6)?,
                    phase: row.get(7)?,
                    verdict: row.get(8)?,
                    deadline_at_ms: row.get(9)?,
                    trigger: row.get(10)?,
                    scheduled_for_ms: row.get(11)?,
                    plan_policy: row.get(12)?,
                    delete_workspace: row.get::<_, i64>(13)? == 1,
                    unscheduled: row.get::<_, i64>(14)? == 1,
                })
            },
        )
        .optional()
        .map_err(db_error)
}

pub(super) fn open_plan_items(
    transaction: &Transaction<'_>,
    request: &ReportRequest<'_>,
    facts: &Facts,
) -> Result<Option<(usize, usize)>, String> {
    let Some(thread_id) = facts.thread_id.as_deref() else {
        return Ok(None);
    };
    let folder: Option<(String, String)> = transaction
        .query_row(
            "SELECT thread.worktree_path,session.plan_folder
             FROM plan_sessions AS session JOIN threads AS thread ON thread.id=session.thread_id
             WHERE session.thread_id=?1 AND session.user_id=?2
             ORDER BY session.created_at_ms DESC LIMIT 1",
            params![thread_id, request.user_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(db_error)?;
    let Some((worktree, folder)) = folder else {
        return Ok(None);
    };
    let directory =
        crate::exec::plan::provision::existing(std::path::Path::new(&worktree), &folder)
            .ok()
            .flatten();
    Ok(directory
        .and_then(|directory| read_progress(&directory))
        .filter(|progress| !progress.is_done())
        .map(|progress| (progress.done, progress.total)))
}

/// Settle the Run by its own report. An intermediate Run tells nobody, so it is
/// acknowledged at once.
pub(super) fn settle(
    transaction: &Transaction<'_>,
    request: &ReportRequest<'_>,
    _facts: &Facts,
    acknowledged: bool,
) -> Result<(), String> {
    transaction
        .execute(
            "UPDATE run_jobs SET state='cancelled',claimed_by=NULL,lease_until_ms=NULL,updated_at_ms=?2
             WHERE run_id=?1 AND state IN ('queued','claimed')",
            params![request.run_id, request.now_ms],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "UPDATE runs SET phase='settled',outcome='succeeded',ended_at_ms=?2,
                 acknowledged_at_ms=CASE WHEN ?3 THEN ?2 ELSE acknowledged_at_ms END,
                 version=version+1,updated_at_ms=?2
             WHERE id=?1 AND phase<>'settled'",
            params![request.run_id, request.now_ms, acknowledged],
        )
        .map_err(db_error)?;
    Ok(())
}

pub(super) fn notify_ready(
    transaction: &Transaction<'_>,
    request: &ReportRequest<'_>,
    facts: &Facts,
) -> Result<(), String> {
    let write = condition_write(&OpenRunCondition {
        organization_id: facts.organization_id.clone(),
        run_id: request.run_id.to_string(),
        loop_id: facts.loop_id.clone(),
        repository_id: facts.repository_id.clone(),
        loop_title: facts.loop_name.clone(),
        phase: RunPhase::Settled,
        outcome: Some(RunOutcome::Succeeded),
        occurred_at_ms: request.now_ms,
        pause: None,
    });
    upsert_within(
        transaction,
        request.user_id,
        &facts.organization_id,
        &write,
        request.now_ms,
    )
}

pub(super) fn next_run_of(
    transaction: &Transaction<'_>,
    run_id: &str,
) -> Result<Option<String>, String> {
    transaction
        .query_row(
            "SELECT id FROM runs WHERE previous_run_id=?1 AND resumes_pursuit_id IS NULL
             ORDER BY attempt_no LIMIT 1",
            [run_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)
}

pub(super) fn next_step(status: Verdict, has_next: bool) -> NextStep {
    match (status, has_next) {
        (Verdict::Blocked, _) => NextStep::WaitForPerson,
        (Verdict::Continue, false) => NextStep::WaitForPerson,
        _ => NextStep::Stop,
    }
}
