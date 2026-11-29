use crate::loops::settings::{IsolationMode, DEFAULT_SANDBOX_PROFILE};
use crate::runs::{RunOutcome, RunPhase};

use super::super::runs::RunRecord;

/// A queued Run job claimed by one local worker under a monotonic fence.
#[derive(Debug, Clone)]
pub struct ClaimedRunJob {
    pub run: RunRecord,
    pub objective: String,
    pub report_timestamp_ms: i64,
    pub isolation_mode: IsolationMode,
    pub sandbox_profile: Option<String>,
    pub fence: i64,
    pub attempt: i64,
    pub worker_id: String,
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

pub(super) fn parse_run_isolation(
    mode: String,
    profile: Option<String>,
) -> rusqlite::Result<(IsolationMode, Option<String>)> {
    let isolation_mode = IsolationMode::parse(&mode).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            0,
            rusqlite::types::Type::Text,
            "isolation mode".into(),
        )
    })?;
    let sandbox_profile = match (isolation_mode, profile) {
        (IsolationMode::SandboxPerRun, None) => Some(DEFAULT_SANDBOX_PROFILE.to_string()),
        (_, profile) => profile,
    };
    Ok((isolation_mode, sandbox_profile))
}
