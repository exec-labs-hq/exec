//! The steps of settling a Loop Run by its own report, shared by every verdict.

use rusqlite::{params, OptionalExtension, Transaction};

use super::super::db_error;
use super::super::notifications::upsert_within;
use super::lineage::ROOT_PARENT_CONVERSATION;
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
    pub(super) plan_ref: Option<String>,
    pub(super) plan_conversation_id: Option<String>,
    pub(super) delete_workspace: bool,
    pub(super) unscheduled: bool,
}

pub(super) fn load(
    transaction: &Transaction<'_>,
    request: &ReportRequest<'_>,
) -> Result<Option<Facts>, String> {
    transaction
        .query_row(
            &format!("SELECT lp.id,lp.name,run.organization_id,run.repository_id,run.pursuit_id,
                    COALESCE(run.thread_id,(SELECT s.thread_id FROM agent_start_requests s WHERE s.idempotency_key=('loop-run:'||run.id||':'||run.start_attempt) AND s.user_id=run.user_id AND s.closed_at_ms IS NULL AND s.stop_requested_at_ms IS NULL AND s.state<>'failed')),
                    COALESCE(run.parent_conversation_id,(SELECT s.conversation_id FROM agent_start_requests s WHERE s.idempotency_key=('loop-run:'||run.id||':'||run.start_attempt) AND s.user_id=run.user_id AND s.closed_at_ms IS NULL AND s.stop_requested_at_ms IS NULL AND s.state<>'failed')),
                    run.phase,run.verdict,run.pursuit_deadline_at_ms,
                    run.trigger,run.scheduled_for_ms,lp.plan_policy,lp.delete_workspace_on_achieved,
                    lp.schedule_json IS NULL,lp.plan_ref,
                    COALESCE((SELECT first.start_spec_json FROM runs first WHERE first.id=run.pursuit_id AND first.user_id=run.user_id),run.start_spec_json),
                    COALESCE({ROOT},run.parent_conversation_id)
             FROM runs AS run JOIN loops AS lp ON lp.id=run.loop_id
             WHERE run.id=?1 AND run.user_id=?2 AND lp.user_id=run.user_id AND run.pursuit_id IS NOT NULL", ROOT = ROOT_PARENT_CONVERSATION),
            params![request.run_id, request.user_id],
            |row| {
                let mut facts = Facts {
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
                    plan_ref: row.get(15)?,
                    plan_conversation_id: row.get(17)?,
                };
                if let Some(spec) = row.get::<_, Option<String>>(16)? {
                    let spec = crate::sessions::spec::AgentStartSpec::from_json(&spec).map_err(|_| rusqlite::Error::InvalidQuery)?;
                    let tag = |prefix: &str| spec.tags.iter().find_map(|tag| tag.strip_prefix(prefix));
                    if let Some(policy) = tag("plan-policy:") {facts.plan_policy = policy.into(); facts.plan_ref = tag("plan:").map(str::to_string);}
                    if let Some(value) = tag("archive-achieved:") {facts.delete_workspace = value == "true";}
                    if let Some(value) = tag("scheduled:") {facts.unscheduled = value == "false";}
                }
                Ok(facts)
            },
        )
        .optional()
        .map_err(db_error)
}

pub(super) fn open_plan_items(
    transaction: &Transaction<'_>,
    request: &ReportRequest<'_>,
    facts: &Facts,
) -> Result<Result<Option<(usize, usize)>, ()>, String> {
    let Some(thread_id) = facts.thread_id.as_deref() else {
        return Ok(Err(()));
    };
    let worktree: Option<String> = transaction
        .query_row(
            "SELECT worktree_path FROM threads WHERE id=?1 AND user_id=?2 AND repository_id=?3",
            params![thread_id, request.user_id, facts.repository_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    let folder = if let Some(folder) = &facts.plan_ref {
        Some(folder.clone())
    } else {
        transaction.query_row("SELECT plan_folder FROM plan_sessions WHERE conversation_id=?1 AND thread_id=?2 AND user_id=?3 AND repository_id=?4",
            params![facts.plan_conversation_id, thread_id, request.user_id, facts.repository_id], |row| row.get(0)).optional().map_err(db_error)?
    };
    let (Some(worktree), Some(folder)) = (worktree, folder) else {
        return Ok(Err(()));
    };
    let directory =
        crate::exec::plan::provision::existing(std::path::Path::new(&worktree), &folder)
            .ok()
            .flatten();
    let Some(progress) = directory.and_then(|directory| read_progress(&directory)) else {
        return Ok(Err(()));
    };
    Ok(Ok(
        (!progress.is_done()).then_some((progress.done, progress.total))
    ))
}

/// Settle the Run by its own report. An intermediate Run tells nobody, so it is
/// acknowledged at once.
pub(super) fn settle(
    transaction: &Transaction<'_>,
    run_id: &str,
    now_ms: i64,
    acknowledged: bool,
) -> Result<(), String> {
    transaction
        .execute(
            "UPDATE run_jobs SET state='cancelled',claimed_by=NULL,lease_until_ms=NULL,updated_at_ms=?2
             WHERE run_id=?1 AND state IN ('queued','claimed')",
            params![run_id, now_ms],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "UPDATE runs SET phase='settled',outcome='succeeded',ended_at_ms=?2,
                 acknowledged_at_ms=CASE WHEN ?3 THEN ?2 ELSE acknowledged_at_ms END,
                 version=version+1,updated_at_ms=?2
             WHERE id=?1 AND phase<>'settled'",
            params![run_id, now_ms, acknowledged],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "UPDATE orchestration_worker_attempts
                SET state='succeeded', ended_at_ms=?2
              WHERE state IN ('admitting','running')
                AND worker_id IN (
                    SELECT id FROM orchestration_workers
                     WHERE run_id=?1 AND parent_worker_id IS NULL AND role='orchestrator'
                )",
            params![run_id, now_ms],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "UPDATE orchestration_workers
                SET state='completed', status_state='ready',
                    status_updated_at_ms=?2, updated_at_ms=?2
              WHERE run_id=?1 AND parent_worker_id IS NULL AND role='orchestrator' AND state='active'",
            params![run_id, now_ms],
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
