use serde::Serialize;

use crate::goal::schedule::{Schedule, ScheduleState};
use crate::goal::GoalSlug;

use crate::store::runs::RunRecord;

/// One new recurring Goal and its first persisted schedule.
///
/// The definition is inserted atomically so a failed recurrence validation
/// cannot leave a Goal that was only half-created.
#[derive(Debug, Clone)]
pub struct CreateScheduledGoal<'a> {
    pub id: &'a str,
    pub user_id: &'a str,
    pub organization_id: &'a str,
    pub repository_id: &'a str,
    pub title: &'a str,
    pub objective: &'a str,
    pub schedule: &'a Schedule,
    pub max_run_seconds: i64,
    pub state: ScheduleState,
    pub now_ms: i64,
}

/// A Goal with its persisted recurrence state, ready for scheduler evaluation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalSchedule {
    pub goal_id: String,
    pub user_id: String,
    pub organization_id: String,
    pub repository_id: String,
    pub slug: GoalSlug,
    pub title: String,
    pub objective: String,
    pub schedule: Schedule,
    pub state: ScheduleState,
    pub max_run_seconds: i64,
    pub next_due_at_ms: Option<i64>,
    pub schedule_cursor_ms: Option<i64>,
    pub version: i64,
}

/// A validated recurrence update for one Goal.
#[derive(Debug, Clone)]
pub struct GoalScheduleUpdate<'a> {
    pub expected_version: i64,
    pub schedule: &'a Schedule,
    pub state: ScheduleState,
    pub max_run_seconds: i64,
    pub now_ms: i64,
}

/// The durable result of evaluating one scheduled Goal occurrence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GoalScheduleAdmission {
    Admitted(RunRecord),
    Existing(RunRecord),
    Skipped(GoalScheduleSkipReason),
}

/// A finite reason a scheduled Goal did not produce a Run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GoalScheduleSkipReason {
    Paused,
    NoActiveRepositoryThread,
    NonexistentLocalTime,
    ExecUnavailable,
    SupersededByNewerOccurrence,
    RunStillActive,
    RunAlreadyQueued,
}

impl GoalScheduleSkipReason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Paused => "schedule_paused",
            Self::NoActiveRepositoryThread => "no_active_repository_thread",
            Self::NonexistentLocalTime => "nonexistent_local_time",
            Self::ExecUnavailable => "exec_unavailable",
            Self::SupersededByNewerOccurrence => "superseded_by_newer_occurrence",
            Self::RunStillActive => "run_still_active",
            Self::RunAlreadyQueued => "run_already_queued",
        }
    }
}

/// An elapsed schedule occurrence that deliberately did not create a Run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MissedGoalOccurrence {
    /// Absent only for a local wall-clock time that did not exist.
    pub occurrence_ms: Option<i64>,
    pub reason: GoalScheduleSkipReason,
}
