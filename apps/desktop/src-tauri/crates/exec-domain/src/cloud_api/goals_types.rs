use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

/// A bounded, server-side filter. This is the cloud repository identifier,
/// never a local path or repository display name.
#[derive(Debug, Clone, Default, Eq, PartialEq)]
pub struct GoalListRequest {
    pub cloud_repository_id: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<u32>,
}

/// The team-safe Goal view emitted by the cloud service.
///
/// Local execution state intentionally has no field here. Unknown fields are
/// refused so a future server-side expansion cannot silently enter this client.
#[derive(Debug, Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudGoal {
    pub id: String,
    pub organization_id: String,
    pub cloud_repository_id: String,
    pub owner_user_id: String,
    pub key: String,
    pub slug: String,
    pub title: String,
    pub objective: String,
    pub origin: GoalOrigin,
    pub plan_id: Option<String>,
    pub plan: Option<CloudGoalPlan>,
    pub priority: GoalPriority,
    pub schedule: Option<CloudGoalSchedule>,
    pub schedule_state: Option<GoalScheduleState>,
    pub max_run_seconds: Option<i64>,
    pub version: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub repository_name: String,
    pub canonical_remote: String,
    pub repository_origin: String,
    pub latest_run: Option<CloudGoalRun>,
}

/// Identity and title of the existing cloud Plan linked to a Goal.
#[derive(Debug, Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudGoalPlan {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum GoalOrigin {
    Chat,
    Plan,
    Schedule,
}

#[derive(Debug, Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum GoalPriority {
    None,
    Low,
    Medium,
    High,
    Urgent,
}

#[derive(Debug, Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum GoalScheduleState {
    Enabled,
    Paused,
}

#[derive(Debug, Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudGoalSchedule {
    pub local_time: String,
    pub weekdays: i32,
    pub timezone: String,
}

/// The team-safe latest Run summary nested in a Goal projection.
#[derive(Debug, Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudGoalRun {
    pub id: String,
    pub organization_id: String,
    pub goal_id: String,
    pub goal_version: i64,
    pub attempt_no: i64,
    pub trigger: GoalRunTrigger,
    pub phase: GoalRunPhase,
    pub progress_summary: Option<String>,
    pub outcome: Option<GoalRunOutcome>,
    pub scheduled_for: Option<DateTime<Utc>>,
    pub started_at: Option<DateTime<Utc>>,
    pub ended_at: Option<DateTime<Utc>>,
    pub version: i64,
    pub projected_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum GoalRunTrigger {
    Chat,
    Plan,
    Schedule,
    Manual,
}

#[derive(Debug, Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum GoalRunPhase {
    Planning,
    Preparing,
    Running,
    NeedsHuman,
    Review,
    Settled,
}

#[derive(Debug, Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum GoalRunOutcome {
    Succeeded,
    Failed,
    Stopped,
    TimeLimitExceeded,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct GoalPageEnvelope {
    pub(super) goals: Vec<CloudGoal>,
    #[serde(deserialize_with = "empty_cursor_is_none")]
    pub(super) next_cursor: Option<String>,
}

fn empty_cursor_is_none<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let cursor = Option::<String>::deserialize(deserializer)?;
    Ok(cursor.filter(|value| !value.is_empty()))
}
