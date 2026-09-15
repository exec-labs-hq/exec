use super::*;

/// The derived facts a Loop screen shows beside its definition.
#[derive(Debug, Clone)]
pub struct LoopViewDetails {
    pub project_name: String,
    pub latest_run: Option<RunRecord>,
    pub latest_decision: Option<AdmissionDecision>,
    pub sync: SyncHealth,
}

impl Default for LoopViewDetails {
    fn default() -> Self {
        Self {
            project_name: String::new(),
            latest_run: None,
            latest_decision: None,
            sync: SyncHealth::Clear,
        }
    }
}

/// One recorded answer to "why did this run, or not".
#[derive(Debug, Clone)]
pub struct AdmissionDecision {
    pub decided_at_ms: i64,
    pub occurrence_ms: Option<i64>,
    pub decision: String,
    pub reason_code: String,
}

/// How a Loop's organization copy is doing. Never affects execution.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncHealth {
    Clear,
    Pending,
    Dead,
}

/// Where to look at a Run. Identities only: never a path.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunLocation {
    pub run_id: String,
    pub thread_id: Option<String>,
    pub report_available: bool,
}

/// How much Loop work is outstanding on this Mac.
#[derive(Debug, Clone, Copy)]
pub struct QueueDepths {
    /// Runs admitted and waiting for an execution slot.
    pub waiting: i64,
    /// Runs whose workspace is being prepared or is prepared and live.
    pub executing: i64,
    /// Projects with waiting Runs that are already at their execution limit.
    /// Waiting behind this is correct behavior, not a fault.
    pub projects_at_capacity: i64,
    pub oldest_waiting_at_ms: Option<i64>,
    pub outbox: i64,
}

/// The identity of a Loop's workspace, as the database holds it.
///
/// The first Run of a Loop proposes it and every later Run is told it.
#[derive(Debug, Clone)]
pub struct WorkspaceIdentity {
    pub thread_id: String,
    pub branch_name: String,
}

/// One Loop's workspace that may be given back to the disk.
#[derive(Debug, Clone)]
pub struct ReclaimableWorkspace {
    pub loop_id: String,
    /// The Run that used the workspace last. Retention is decided about it, and
    /// its report is the one the directory still holds.
    pub run_id: String,
    #[allow(dead_code)]
    pub thread_id: String,
    pub worktree_path: String,
    pub repository_path: String,
    /// The Run's branch. Reclaiming the directory may remove it, but only once
    /// the report commit is pinned somewhere the branch is not.
    pub branch_name: String,
    /// Absent means the report was never committed, and the workspace holds
    /// the only copy of it.
    pub report_commit_sha: Option<String>,
}

/// One Run-backed workspace, as the Project tree needs it.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopWorkspaceEntry {
    pub thread_id: String,
    pub run_id: String,
    pub loop_id: String,
    pub project_id: String,
    pub loop_name: String,
    pub status: RunStatus,
}

/// The roots that may hold one Run's report on this Mac.
#[derive(Debug, Clone)]
pub struct ReportSources {
    /// The Run's own worktree, when this Mac produced the Run.
    pub worktree_path: Option<String>,
    /// The Project checkout, which has the report once it is committed and
    /// pulled. This is the only source a teammate has.
    pub project_path: Option<String>,
    /// The commit on the Run's branch that carries the report, when there is
    /// one. Validated to be a plain object name here so no caller has to treat
    /// it as untrusted text on a command line.
    pub commit_sha: Option<String>,
}

/// One thing worth telling the person about, once.
#[derive(Debug, Clone)]
pub struct RunNotice {
    pub run_id: String,
    pub run_version: i64,
    pub loop_id: String,
    pub organization_id: String,
    pub project_id: String,
    pub loop_name: String,
    pub status: RunStatus,
}

/// One Loop condition that is open right now.
///
/// Carries the workspace it belongs to, because the inbox is per workspace and
/// this crosses them.
#[derive(Debug, Clone)]
pub struct OpenLoopCondition {
    pub organization_id: String,
    pub run_id: String,
    pub loop_id: String,
    pub project_id: String,
    pub loop_name: String,
    pub status: RunStatus,
    pub reason_code: Option<String>,
    pub occurred_at_ms: i64,
}

/// Where a Run's report was written, relative to Exec's managed report root.
#[derive(Debug, Clone)]
pub struct ReportRecord {
    pub relative_path: String,
    pub byte_length: i64,
    pub sha256: String,
    /// The commit that carries this report on the Run's branch, when it was
    /// committed. Absent means the report exists only as a file in a workspace,
    /// which is what stops that workspace from ever being reclaimed.
    pub commit_sha: Option<String>,
}
