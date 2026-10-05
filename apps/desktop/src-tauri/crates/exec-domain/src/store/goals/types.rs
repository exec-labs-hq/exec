use serde::Serialize;

use super::super::runs::RunListPage;
use crate::goal::GoalSlug;

#[path = "schedule_types.rs"]
mod schedule_types;

pub use schedule_types::{
    CreateScheduledGoal, GoalSchedule, GoalScheduleAdmission, GoalScheduleSkipReason,
    GoalScheduleUpdate, MissedGoalOccurrence,
};

#[derive(Debug, Clone)]
pub struct CreateGoal<'a> {
    pub id: &'a str,
    pub user_id: &'a str,
    pub organization_id: &'a str,
    pub repository_id: &'a str,
    pub slug: &'a GoalSlug,
    pub title: &'a str,
    pub objective: &'a str,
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
    pub title: String,
    pub objective: String,
    pub version: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub archived_at_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalDetail {
    pub goal: GoalRecord,
    pub runs: RunListPage,
}
