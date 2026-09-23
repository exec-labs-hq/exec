use serde::Serialize;

use super::{GoalRecord, RunRecord};
use crate::goal::GoalLane;

/// Repository context rendered on every Goal board card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalBoardRepository {
    pub name: String,
    pub branch: String,
}

/// The display cadence for a recurring Goal.
///
/// The renderer owns localized copy. The local projection only distinguishes
/// the two product cadence categories used by the board.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalScheduleCard {
    pub cadence_label: String,
}

/// Counts backed by this machine's orchestration ledger for the latest Run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalWorkerAggregate {
    pub working: i64,
    pub queued: i64,
}

/// One Goal and the bounded facts needed to render its board card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalCard {
    pub goal: GoalRecord,
    pub latest_run: Option<RunRecord>,
    pub lane: GoalLane,
    pub repository: GoalBoardRepository,
    pub schedule: Option<GoalScheduleCard>,
    pub local_workers: Option<LocalWorkerAggregate>,
    pub harness_id: Option<String>,
}
