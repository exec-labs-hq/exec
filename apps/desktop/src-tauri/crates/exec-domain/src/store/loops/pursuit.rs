//! Admitting the first Run of a pursuit.
//!
//! A pursuit is the set of Runs that share `pursuit_id`, which is the first
//! Run's id. Admission freezes everything the Run will be launched with - the
//! brief, the agent, the workspace choice, and the deadline - so editing the
//! Loop later never changes a Run already admitted.

use chrono::TimeZone;
use rusqlite::{params, Connection, OptionalExtension, Transaction};

use super::super::db_error;
use super::super::runs::{row_to_run, RunRecord, RunTrigger, RUN_COLUMNS};
use super::run_insert::{insert_run, NewRun};
use super::schedule::settings_from_row;
use super::LoopSchedule;
use crate::loops::brief::{build_brief, BriefContext, GUIDE_SKILL};
use crate::loops::schedule::Schedule;
use crate::loops::settings::{LoopSettings, PlanPolicy};
use crate::sessions::spec::{AgentStartSpec, FrozenSpec, Workspace};

/// Time kept free between the end of a pursuit and the next time.
pub(super) const PURSUIT_MARGIN_MS: i64 = 10 * 60 * 1000;
/// A pursuit with less time than this left cannot do useful work.
pub(super) const MIN_PURSUIT_MS: i64 = 60 * 1000;

/// A Loop as far as starting it is concerned. The schedule is optional because
/// a Loop with none starts only when a person asks.
pub(super) struct StartableLoop {
    pub loop_id: String,
    pub user_id: String,
    pub organization_id: String,
    pub repository_id: String,
    pub name: String,
    pub goal: String,
    pub schedule: Option<Schedule>,
    pub time_limit_seconds: i64,
    pub settings: LoopSettings,
    pub version: i64,
}

/// The time limit a Loop without one gets.
pub(super) const DEFAULT_TIME_LIMIT_SECONDS: i64 = 7_200;

impl From<&LoopSchedule> for StartableLoop {
    fn from(schedule: &LoopSchedule) -> Self {
        Self {
            loop_id: schedule.loop_id.clone(),
            user_id: schedule.user_id.clone(),
            organization_id: schedule.organization_id.clone(),
            repository_id: schedule.repository_id.clone(),
            name: schedule.name.clone(),
            goal: schedule.goal.clone(),
            schedule: Some(schedule.schedule.clone()),
            time_limit_seconds: schedule.time_limit_seconds,
            settings: schedule.settings.clone(),
            version: schedule.version,
        }
    }
}

pub(super) fn read_startable(
    transaction: &Connection,
    user_id: &str,
    loop_id: &str,
) -> Result<Option<StartableLoop>, String> {
    transaction
        .query_row(
            "SELECT lp.id,lp.user_id,lp.organization_id,lp.repository_id,lp.name,lp.goal,
                    lp.schedule_json,lp.time_limit_seconds,lp.version,
                    lp.harness_id,lp.model_id,lp.effort,lp.plan_policy,lp.delete_workspace_on_achieved
             FROM loops AS lp
             JOIN repositories AS repository
               ON repository.id=lp.repository_id AND repository.user_id=lp.user_id
              AND repository.deleted_at IS NULL
             WHERE lp.id=?1 AND lp.user_id=?2 AND lp.archived_at_ms IS NULL",
            params![loop_id, user_id],
            |row| {
                let schedule_json: Option<String> = row.get(6)?;
                let schedule = schedule_json
                    .map(|json| {
                        Schedule::from_json(&json).map_err(|error| {
                            rusqlite::Error::FromSqlConversionFailure(
                                6,
                                rusqlite::types::Type::Text,
                                error.to_string().into(),
                            )
                        })
                    })
                    .transpose()?;
                Ok(StartableLoop {
                    loop_id: row.get(0)?,
                    user_id: row.get(1)?,
                    organization_id: row.get(2)?,
                    repository_id: row.get(3)?,
                    name: row.get(4)?,
                    goal: row.get(5)?,
                    schedule,
                    time_limit_seconds: row
                        .get::<_, Option<i64>>(7)?
                        .unwrap_or(DEFAULT_TIME_LIMIT_SECONDS),
                    version: row.get(8)?,
                    settings: settings_from_row(row, 9)?,
                })
            },
        )
        .optional()
        .map_err(db_error)
}

/// What the first Run of a pursuit is admitted with.
pub(super) struct FirstRun<'a> {
    pub schedule: &'a StartableLoop,
    pub trigger: RunTrigger,
    pub activation_key: &'a str,
    pub scheduled_for_ms: Option<i64>,
    pub deadline_at_ms: i64,
    pub now_ms: i64,
    /// Set when a person resumed a paused pursuit.
    pub resume: Option<Resume<'a>>,
}

pub(super) struct Resume<'a> {
    pub pursuit_id: &'a str,
    pub previous_run_id: &'a str,
    pub previous_summary: &'a str,
    pub message: Option<&'a str>,
    /// The work tree the paused pursuit used, when it had one.
    pub thread_id: Option<&'a str>,
}

pub(super) fn read_run_by_activation(
    transaction: &Transaction<'_>,
    user_id: &str,
    activation_key: &str,
) -> Result<Option<RunRecord>, String> {
    transaction
        .query_row(
            &format!(
                "SELECT {RUN_COLUMNS} FROM runs AS run
                 WHERE run.activation_key=?1 AND run.user_id=?2"
            ),
            params![activation_key, user_id],
            |row| row_to_run(row, 0).map(|run| run.expect("selected Run exists")),
        )
        .optional()
        .map_err(db_error)
}

/// The deadline of a pursuit admitted at `now_ms`, or the reason it cannot be.
///
/// The time limit counts from now, and the pursuit must end ten minutes before
/// the next time the schedule would start another.
pub(super) fn pursuit_deadline_ms(
    schedule: &StartableLoop,
    now_ms: i64,
) -> Result<i64, DeadlineRefusal> {
    let by_limit = now_ms + schedule.time_limit_seconds * 1000;
    let next = schedule
        .schedule
        .as_ref()
        .and_then(|schedule| schedule.resolve().ok())
        .and_then(|resolved| resolved.next_after(crate::loops::schedule::from_ms(now_ms)?))
        .map(crate::loops::schedule::to_ms);
    let deadline = match next {
        Some(next) => by_limit.min(next - PURSUIT_MARGIN_MS),
        None => by_limit,
    };
    if deadline - now_ms < MIN_PURSUIT_MS {
        return Err(DeadlineRefusal::TooCloseToNextTime);
    }
    Ok(deadline)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum DeadlineRefusal {
    TooCloseToNextTime,
}
/// The title of a new work tree: `<Loop name> - Oct 5, 07:00` in the Loop's own zone.
pub(super) fn workspace_title(schedule: &StartableLoop, at_ms: i64) -> String {
    let zone: chrono_tz::Tz = schedule
        .schedule
        .as_ref()
        .and_then(|schedule| schedule.timezone.parse().ok())
        .unwrap_or(chrono_tz::UTC);
    let local = zone
        .timestamp_millis_opt(at_ms)
        .single()
        .map(|time| time.format("%b %-d, %H:%M").to_string())
        .unwrap_or_default();
    let title = format!("{} - {local}", schedule.name);
    title.chars().take(200).collect()
}

/// What every Run of a Loop is launched with, frozen so it can be replayed exactly.
pub(super) fn launch_spec(
    schedule: &StartableLoop,
    run_id: &str,
    workspace: Workspace,
    planning_request: Option<String>,
    prompt: &str,
) -> Result<FrozenSpec, String> {
    let harness_id = schedule
        .settings
        .harness_id
        .clone()
        .ok_or_else(|| "Loop has no agent.".to_string())?;
    AgentStartSpec {
        repository_id: schedule.repository_id.clone(),
        workspace,
        harness_id,
        model_id: schedule.settings.model_id.clone(),
        effort: schedule.settings.effort.clone(),
        prompt: prompt.to_string(),
        planning_request,
        requires: vec!["exec_mcp".to_string(), format!("skill:{GUIDE_SKILL}")],
        tags: vec![
            format!("loop:{}", schedule.loop_id),
            format!("run:{run_id}"),
        ],
    }
    .freeze()
    .map_err(|_| "Loop settings are not valid.".to_string())
}

/// Insert Run 1 of a pursuit and its job, frozen and queued.
pub(super) fn insert_first_run(
    transaction: &Transaction<'_>,
    request: &FirstRun<'_>,
) -> Result<RunRecord, String> {
    let schedule = request.schedule;
    let (workspace, planning, continuing) = match request.resume.as_ref().and_then(|r| r.thread_id)
    {
        Some(thread_id) => (
            Workspace::Existing {
                thread_id: thread_id.to_string(),
            },
            None,
            true,
        ),
        None => (
            Workspace::New {
                title: workspace_title(
                    schedule,
                    request.scheduled_for_ms.unwrap_or(request.now_ms),
                ),
            },
            (schedule.settings.plan_policy == PlanPolicy::Agent).then(|| schedule.goal.clone()),
            false,
        ),
    };
    let brief = build_brief(
        &schedule.goal,
        &BriefContext {
            previous_summary: request.resume.as_ref().map(|r| r.previous_summary),
            person_message: request.resume.as_ref().and_then(|r| r.message),
            continuing,
        },
    );
    let run_id = format!("run_{}", uuid::Uuid::new_v4());
    let spec = launch_spec(schedule, &run_id, workspace, planning, &brief)?;
    insert_run(
        transaction,
        &NewRun {
            run_id: &run_id,
            loop_id: &schedule.loop_id,
            loop_version: schedule.version,
            user_id: &schedule.user_id,
            organization_id: &schedule.organization_id,
            repository_id: &schedule.repository_id,
            trigger: request.trigger,
            activation_key: request.activation_key,
            scheduled_for_ms: request.scheduled_for_ms,
            thread_id: request.resume.as_ref().and_then(|r| r.thread_id),
            brief: &brief,
            deadline_at_ms: request.deadline_at_ms,
            now_ms: request.now_ms,
            pursuit_id: &run_id,
            resumes_pursuit_id: request.resume.as_ref().map(|r| r.pursuit_id),
            previous_run_id: request.resume.as_ref().map(|r| r.previous_run_id),
            spec: &spec,
        },
    )
}
