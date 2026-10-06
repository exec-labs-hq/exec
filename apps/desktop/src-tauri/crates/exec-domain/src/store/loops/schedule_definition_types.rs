use serde::Serialize;

use crate::loops::schedule::{Schedule, ScheduleState};
use crate::loops::settings::{LoopSettings, SchedulePause};

/// The owner-scoped recurrence facts required by the local definition editor.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopDefinition {
    pub loop_id: String,
    pub repository_id: String,
    pub repository_name: String,
    pub name: String,
    pub goal: String,
    pub schedule: Option<Schedule>,
    pub state: ScheduleState,
    pub time_limit_seconds: i64,
    pub next_due_at_ms: Option<i64>,
    pub version: i64,
    #[serde(flatten)]
    pub settings: LoopSettings,
    pub plan_ref: Option<String>,
    pub completed_at_ms: Option<i64>,
    pub pause: Option<SchedulePause>,
    pub latest_run_id: Option<String>,
    pub latest_run_phase: Option<String>,
    pub latest_run_needs_human: bool,
    pub latest_run_verdict: Option<String>,
}
