use serde::Serialize;

use crate::goal::schedule::{Schedule, ScheduleState};

/// The owner-scoped recurrence facts required by the local definition editor.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalScheduleDefinition {
    pub goal_id: String,
    pub repository_id: String,
    pub repository_name: String,
    pub title: String,
    pub objective: String,
    pub schedule: Schedule,
    pub state: ScheduleState,
    pub max_run_seconds: i64,
    pub next_due_at_ms: Option<i64>,
    pub version: i64,
}
