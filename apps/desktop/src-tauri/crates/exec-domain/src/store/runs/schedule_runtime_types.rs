use crate::goal::{RunOutcome, RunPhase};

use super::RunRecord;

/// A queued Run job claimed by one local worker under a monotonic fence.
#[derive(Debug, Clone)]
pub struct ClaimedRunJob {
    pub run: RunRecord,
    pub objective: String,
    pub report_timestamp_ms: i64,
    pub fence: i64,
    pub attempt: i64,
    pub worker_id: String,
}

/// One notification effect ready for best-effort operating-system delivery.
#[derive(Debug, Clone)]
pub struct RunNotice {
    pub run_id: String,
    pub run_version: i64,
    pub goal_id: String,
    pub organization_id: String,
    pub repository_id: String,
    pub goal_title: String,
    pub phase: RunPhase,
    pub outcome: Option<RunOutcome>,
}

/// A Run that currently needs a person's attention.
#[derive(Debug, Clone)]
pub struct OpenRunCondition {
    pub organization_id: String,
    pub run_id: String,
    pub goal_id: String,
    pub repository_id: String,
    pub goal_title: String,
    pub phase: RunPhase,
    pub outcome: Option<RunOutcome>,
    pub occurred_at_ms: i64,
}
