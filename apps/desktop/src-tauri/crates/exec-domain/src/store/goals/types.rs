use serde::{Deserialize, Serialize};

use crate::goal::{GoalKey, GoalSlug, RunOutcome, RunPhase};

#[path = "board_types.rs"]
mod board_types;
#[path = "schedule_types.rs"]
mod schedule_types;

pub use board_types::{GoalBoardRepository, GoalCard, GoalScheduleCard, LocalWorkerAggregate};
pub use schedule_types::{
    CreateScheduledGoal, GoalSchedule, GoalScheduleAdmission, GoalScheduleSkipReason,
    GoalScheduleUpdate, MissedGoalOccurrence,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalOrigin {
    Chat,
    Plan,
    Schedule,
}

impl GoalOrigin {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::Plan => "plan",
            Self::Schedule => "schedule",
        }
    }

    pub(crate) fn parse(value: &str) -> Result<Self, String> {
        match value {
            "chat" => Ok(Self::Chat),
            "plan" => Ok(Self::Plan),
            "schedule" => Ok(Self::Schedule),
            _ => Err("invalid Goal origin".to_string()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalPriority {
    None,
    Low,
    Medium,
    High,
    Urgent,
}

impl GoalPriority {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Urgent => "urgent",
        }
    }

    pub(crate) fn parse(value: &str) -> Result<Self, String> {
        match value {
            "none" => Ok(Self::None),
            "low" => Ok(Self::Low),
            "medium" => Ok(Self::Medium),
            "high" => Ok(Self::High),
            "urgent" => Ok(Self::Urgent),
            _ => Err("invalid Goal priority".to_string()),
        }
    }
}

#[derive(Debug, Clone)]
pub struct CreateGoal<'a> {
    pub id: &'a str,
    pub user_id: &'a str,
    pub organization_id: &'a str,
    pub repository_id: &'a str,
    pub slug: &'a GoalSlug,
    pub title: &'a str,
    pub objective: &'a str,
    pub origin: GoalOrigin,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalRecord {
    pub id: String,
    pub user_id: String,
    pub organization_id: String,
    pub repository_id: String,
    pub slug: GoalSlug,
    pub key: GoalKey,
    pub title: String,
    pub objective: String,
    pub origin: GoalOrigin,
    pub plan_id: Option<String>,
    pub priority: GoalPriority,
    pub version: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub archived_at_ms: Option<i64>,
}

/// An edit cannot set a Goal's lane because the lane is derived from Runs.
#[derive(Debug, Clone)]
pub struct GoalPatch<'a> {
    pub title: Option<&'a str>,
    pub objective: Option<&'a str>,
    pub priority: Option<GoalPriority>,
}

impl GoalPatch<'_> {
    pub(crate) fn is_empty(&self) -> bool {
        self.title.is_none() && self.objective.is_none() && self.priority.is_none()
    }
}

#[derive(Debug, Clone)]
pub struct NewRun<'a> {
    pub id: &'a str,
    pub goal_id: &'a str,
    pub user_id: &'a str,
    pub thread_id: &'a str,
    pub parent_conversation_id: Option<&'a str>,
    pub trigger: RunTrigger,
    pub phase: RunPhase,
    pub brief_snapshot: &'a str,
    pub max_run_seconds: i64,
    pub report_timestamp_ms: i64,
    pub now_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RunTrigger {
    Chat,
    Plan,
    Schedule,
    Manual,
}

impl RunTrigger {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::Plan => "plan",
            Self::Schedule => "schedule",
            Self::Manual => "manual",
        }
    }

    pub(crate) fn parse(value: &str) -> Result<Self, String> {
        match value {
            "chat" => Ok(Self::Chat),
            "plan" => Ok(Self::Plan),
            "schedule" => Ok(Self::Schedule),
            "manual" => Ok(Self::Manual),
            _ => Err("invalid Run trigger".to_string()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    pub id: String,
    pub goal_id: String,
    #[serde(skip)]
    pub goal_version: i64,
    pub user_id: String,
    pub organization_id: String,
    pub repository_id: String,
    pub attempt_no: i64,
    pub trigger: RunTrigger,
    pub thread_id: String,
    pub parent_conversation_id: Option<String>,
    pub reseat_count: i64,
    pub phase: RunPhase,
    pub outcome: Option<RunOutcome>,
    pub brief_snapshot: String,
    pub max_run_seconds: i64,
    pub report_timestamp_ms: i64,
    pub scheduled_for_ms: Option<i64>,
    pub deadline_at_ms: Option<i64>,
    pub started_at_ms: Option<i64>,
    pub ended_at_ms: Option<i64>,
    pub version: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// One stable keyset position in a Goal board ordered by newest update first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoalCursor {
    pub updated_at_ms: i64,
    pub goal_id: String,
}

/// One stable keyset position in a Goal's Run history ordered by newest attempt first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoalRunCursor {
    pub attempt_no: i64,
    pub run_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalBoardPage {
    pub items: Vec<GoalCard>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunListPage {
    pub items: Vec<RunRecord>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalDetail {
    pub goal: GoalRecord,
    pub runs: RunListPage,
}
