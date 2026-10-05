use serde::Serialize;

use crate::loops::schedule::{Schedule, ScheduleState};
use crate::loops::settings::{LoopSettings, SchedulePause};
use crate::loops::LoopSlug;

use crate::store::runs::RunRecord;

/// One new recurring Loop and its first persisted schedule.
///
/// The definition is inserted atomically so a failed recurrence validation
/// cannot leave a Loop that was only half-created.
#[derive(Debug, Clone)]
pub struct CreateLoop<'a> {
    pub id: &'a str,
    pub user_id: &'a str,
    pub organization_id: &'a str,
    pub repository_id: &'a str,
    pub name: &'a str,
    pub goal: &'a str,
    pub schedule: &'a Schedule,
    pub time_limit_seconds: i64,
    pub state: ScheduleState,
    pub settings: LoopSettings,
    pub now_ms: i64,
}

/// A Loop with its persisted recurrence state, ready for scheduler evaluation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopSchedule {
    pub loop_id: String,
    pub user_id: String,
    pub organization_id: String,
    pub repository_id: String,
    pub slug: LoopSlug,
    pub name: String,
    pub goal: String,
    pub schedule: Schedule,
    pub state: ScheduleState,
    pub time_limit_seconds: i64,
    pub next_due_at_ms: Option<i64>,
    pub schedule_cursor_ms: Option<i64>,
    pub version: i64,
    pub settings: LoopSettings,
    pub plan_ref: Option<String>,
    pub completed_at_ms: Option<i64>,
    pub pause: Option<SchedulePause>,
}

/// A validated recurrence update for one Loop.
#[derive(Debug, Clone)]
pub struct LoopScheduleUpdate<'a> {
    pub expected_version: i64,
    pub schedule: &'a Schedule,
    pub state: ScheduleState,
    pub time_limit_seconds: i64,
    pub settings: LoopSettings,
    pub now_ms: i64,
}

/// The durable result of evaluating one scheduled Loop occurrence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoopScheduleAdmission {
    Admitted(RunRecord),
    Existing(RunRecord),
    Skipped(LoopScheduleSkipReason),
}

/// A finite reason a scheduled Loop did not produce a Run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoopScheduleSkipReason {
    Paused,
    AgentNotChosen,
    TooCloseToNextTime,
    NonexistentLocalTime,
    ExecUnavailable,
    SupersededByNewerOccurrence,
    RunStillActive,
    RunAlreadyQueued,
}

impl LoopScheduleSkipReason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Paused => "schedule_paused",
            Self::AgentNotChosen => "agent_not_chosen",
            Self::TooCloseToNextTime => "too_close_to_next_time",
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
pub struct MissedLoopOccurrence {
    /// Absent only for a local wall-clock time that did not exist.
    pub occurrence_ms: Option<i64>,
    pub reason: LoopScheduleSkipReason,
}
