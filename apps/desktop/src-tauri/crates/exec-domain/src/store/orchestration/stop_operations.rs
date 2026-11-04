//! Durable, generation-fenced cancellation plans for an orchestration tree.

mod agent_stop;
mod initial_cleanup;
pub(super) use initial_cleanup::{initial_cleanup_target, retain_initial_cleanup};
mod operations;
mod personal_archive;
pub(crate) use personal_archive::personal_archive_ready;
mod queued;
#[cfg(test)]
mod queued_scope_tests;
#[cfg(test)]
mod queued_tests;
mod records;
mod recovery;
mod tree;

use serde::{Deserialize, Serialize};

pub(super) use agent_stop::stop_subtree;
pub use agent_stop::{AgentStop, StopMode, StopState};
pub(crate) use recovery::create_terminal_descendant_stop_operation;

/// Stable error returned when a confirmation was based on an old tree view.
pub const STOP_OPERATION_STALE: &str = "stop_operation_stale";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopScope {
    Worker,
    Branch,
    Run,
}

impl StopScope {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Worker => "worker",
            Self::Branch => "branch",
            Self::Run => "run",
        }
    }

    pub(super) fn parse(value: &str) -> Result<Self, String> {
        match value {
            "worker" => Ok(Self::Worker),
            "branch" => Ok(Self::Branch),
            "run" => Ok(Self::Run),
            _ => Err("The stored stop scope is invalid.".to_string()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopTargetKind {
    LeafWorker,
    SubOrchestrator,
    RootOrchestrator,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopOperationCause {
    UserStopped,
    CoordinatorTerminal,
}

impl StopOperationCause {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::UserStopped => "user_stopped",
            Self::CoordinatorTerminal => "coordinator_terminal",
        }
    }

    pub(super) fn parse(value: &str) -> Result<Self, String> {
        match value {
            "user_stopped" => Ok(Self::UserStopped),
            "coordinator_terminal" => Ok(Self::CoordinatorTerminal),
            _ => Err("The stored stop cause is invalid.".to_string()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StopTarget {
    pub worker_id: String,
    pub generation: i64,
    pub may_have_mutated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StopPreview {
    pub run_id: String,
    pub worker_id: String,
    pub target_kind: StopTargetKind,
    pub scope: StopScope,
    pub active_target_count: i64,
    pub active_descendant_count: i64,
    pub may_have_partial_changes: bool,
    pub tree_version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StopOperation {
    pub operation_id: String,
    pub run_id: String,
    pub target_worker_id: String,
    pub target_generation: i64,
    pub scope: StopScope,
    pub cause: StopOperationCause,
    pub state: String,
    pub target_count: i64,
    pub targets: Vec<StopTarget>,
    #[serde(skip_serializing)]
    pub user_id: String,
    #[serde(skip_serializing)]
    pub thread_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopOperationStart {
    pub operation: StopOperation,
    pub created: bool,
}
