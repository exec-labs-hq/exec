//! Admitting the first Run of a pursuit.
//!
//! A pursuit is the set of Runs that share `pursuit_id`, which is the first
//! Run's id. Admission freezes everything the Run will be launched with - the
//! brief, the agent, the workspace choice, and the deadline - so editing the
//! Loop later never changes a Run already admitted.

use chrono::TimeZone;
use rusqlite::{params, OptionalExtension, Transaction};

use super::super::db_error;
use super::super::runs::{row_to_run, RunRecord, RunTrigger, RUN_COLUMNS};
use super::schedule::settings_from_row;
use super::LoopSchedule;
use crate::loops::brief::{build_brief, BriefContext, GUIDE_SKILL};
use crate::loops::schedule::Schedule;
use crate::loops::settings::{LoopSettings, PlanPolicy};
use crate::sessions::spec::{AgentStartSpec, Workspace};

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
    transaction: &Transaction<'_>,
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

/// Insert Run 1 of a pursuit and its job, frozen and queued.
pub(super) fn insert_first_run(
    transaction: &Transaction<'_>,
    request: &FirstRun<'_>,
) -> Result<RunRecord, String> {
    let schedule = request.schedule;
    let harness_id = schedule
        .settings
        .harness_id
        .clone()
        .ok_or_else(|| "Loop has no agent.".to_string())?;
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
    let spec = AgentStartSpec {
        repository_id: schedule.repository_id.clone(),
        workspace,
        harness_id,
        model_id: schedule.settings.model_id.clone(),
        effort: schedule.settings.effort.clone(),
        prompt: brief.clone(),
        planning_request: planning,
        requires: vec!["exec_mcp".to_string(), format!("skill:{GUIDE_SKILL}")],
        tags: vec![
            format!("loop:{}", schedule.loop_id),
            format!("run:{run_id}"),
        ],
    }
    .freeze()
    .map_err(|_| "Loop settings are not valid.".to_string())?;
    let attempt_no: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(attempt_no),0)+1 FROM runs WHERE loop_id=?1",
            [&schedule.loop_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let remaining_seconds = ((request.deadline_at_ms - request.now_ms) / 1000).clamp(60, 2_592_000);
    transaction
        .execute(
            "INSERT INTO runs(
               id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
               activation_key,scheduled_for_ms,thread_id,parent_conversation_id,phase,brief_snapshot,
               max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,
               pursuit_id,pursuit_deadline_at_ms,resumes_pursuit_id,previous_run_id,
               start_spec_json,start_spec_sha256
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,NULL,'queued',?12,?13,?14,?14,?14,
                      ?1,?15,?16,?17,?18,?19)",
            params![
                run_id,
                schedule.loop_id,
                schedule.version,
                schedule.user_id,
                schedule.organization_id,
                schedule.repository_id,
                attempt_no,
                request.trigger.as_str(),
                request.activation_key,
                request.scheduled_for_ms,
                request.resume.as_ref().and_then(|r| r.thread_id),
                brief,
                remaining_seconds,
                request.now_ms,
                request.deadline_at_ms,
                request.resume.as_ref().map(|r| r.pursuit_id),
                request.resume.as_ref().map(|r| r.previous_run_id),
                spec.json,
                spec.sha256,
            ],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "INSERT INTO run_jobs(run_id,state,attempt,fence,not_before_ms,created_at_ms,updated_at_ms)
             VALUES(?1,'queued',0,0,?2,?2,?2)",
            params![run_id, request.now_ms],
        )
        .map_err(db_error)?;
    read_run_by_activation(transaction, &schedule.user_id, request.activation_key)?
        .ok_or_else(|| "Run was not persisted.".to_string())
}
