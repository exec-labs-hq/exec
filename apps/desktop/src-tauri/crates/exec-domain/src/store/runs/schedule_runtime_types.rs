use crate::runs::{RunOutcome, RunPhase};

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
    pub loop_id: String,
    pub organization_id: String,
    pub repository_id: String,
    pub loop_title: String,
    pub phase: RunPhase,
    pub outcome: Option<RunOutcome>,
}

/// A Run that currently needs a person's attention.
#[derive(Debug, Clone)]
pub struct OpenRunCondition {
    pub organization_id: String,
    pub run_id: String,
    pub loop_id: String,
    pub repository_id: String,
    pub loop_title: String,
    pub phase: RunPhase,
    pub outcome: Option<RunOutcome>,
    pub occurred_at_ms: i64,
    /// Set for a pursuit that paused: the inbox row is then built from what the
    /// pause saved, so it is the very row the pause transaction wrote.
    pub pause: Option<PausedCondition>,
}

/// What a pause saved on its Run.
#[derive(Debug, Clone)]
pub struct PausedCondition {
    pub pursuit_id: String,
    pub code: crate::loops::failure::PauseCode,
    pub issue: String,
}
