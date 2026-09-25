use serde::Serialize;

/// Completed batches retained per worktree.
///
/// History is useful for comparing what successive reviewers said; it is not an
/// archive. Ten is enough to look back over a task's working session without
/// letting a busy worktree accumulate review rows forever.
pub const RETAINED_BATCHES_PER_WORKTREE: usize = 10;

/// Workspace review is the only durable review scope.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewScope {
    Workspace,
}

impl ReviewScope {
    pub fn as_str(self) -> &'static str {
        "workspace"
    }
}

/// How far an admission got. `requested` and `preparing` are both live; only
/// `admitted` and `failed` are answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdmissionPhase {
    Requested,
    Preparing,
    Admitted,
    Failed,
}

impl AdmissionPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Requested => "requested",
            Self::Preparing => "preparing",
            Self::Admitted => "admitted",
            Self::Failed => "failed",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "requested" => Some(Self::Requested),
            "preparing" => Some(Self::Preparing),
            "admitted" => Some(Self::Admitted),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }

    /// Whether this phase is an answer the caller may observe and stop polling.
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Admitted | Self::Failed)
    }
}

/// One admission, as an observer sees it.
///
/// The stored row also holds the owning user and the request hash. Neither is
/// projected: ownership is proven by the query rather than returned for a
/// caller to re-check, and the hash exists only to refuse a reused operation
/// id. Returning either would invite a caller to make a decision the journal
/// has already made.
#[derive(Debug, Clone)]
pub struct AdmissionRecord {
    pub operation_id: String,
    pub requested_batch_id: String,
    pub scope: ReviewScope,
    pub scope_id: String,
    pub phase: AdmissionPhase,
    pub reason_code: Option<String>,
}

#[derive(Debug, Clone)]
pub struct RunRecord {
    pub run_id: String,
    pub batch_id: String,
    pub user_id: String,
    pub scope: ReviewScope,
    pub scope_id: String,
    pub reviewer_order: i64,
    pub output_path_relative: String,
    pub process_epoch: String,
}

/// A cleanup obligation created before workspace capture can allocate a source
/// export or Git pin. It contains only stable local identifiers, never source
/// paths or review content.
#[derive(Debug, Clone)]
pub struct WorkspaceCleanupRecord {
    pub batch_id: String,
    pub user_id: String,
    pub thread_id: String,
    pub tree_oid: Option<String>,
}

/// Claiming an admission has three distinct outcomes, and collapsing any two of
/// them is how a duplicate submission becomes a duplicate provider charge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AdmissionClaim {
    /// This process now owns the admission and must drive it to an answer.
    Claimed,
    /// The identical request is already in flight or already answered. The
    /// caller observes the existing operation rather than starting a second.
    Replay(AdmissionPhase),
    /// The same operation id was reused for different content. Nothing is
    /// started, because the caller and the journal disagree about what was asked.
    Conflict,
}
// --- workspace review results ------------------------------------------------
//
// Local-only by design. A workspace review describes uncommitted code on one
// person's machine, so its comments and run metadata never leave this device.

/// One reviewer's durable row.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReviewRun {
    pub id: String,
    pub batch_id: String,
    pub harness_id: String,
    pub model_id: String,
    pub reviewer_order: i64,
    pub comment_limit: i64,
    pub state: String,
    pub reason_code: Option<String>,
    pub started_at: Option<i64>,
    pub completed_at: Option<i64>,
}

/// One submission against one captured tree.
///
/// `state` and `completed_at` are derived from the runs rather than stored, for
/// the same reason the plans service derives them: a stored copy could disagree
/// with the rows it summarizes, and the copy is what the UI would show.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReviewBatch {
    pub id: String,
    pub thread_id: String,
    pub repository_id: String,
    pub base_commit: String,
    pub head_commit: String,
    pub tree_oid: String,
    pub changed_file_count: i64,
    pub created_at: i64,
    pub state: &'static str,
    pub completed_at: Option<i64>,
    pub runs: Vec<WorkspaceReviewRun>,
}

/// One immutable finding.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReviewComment {
    pub id: String,
    pub run_id: String,
    pub path: Option<String>,
    pub start_line: Option<i64>,
    pub end_line: Option<i64>,
    pub severity: String,
    pub title: String,
    pub body: String,
    pub harness_id: String,
    pub model_id: String,
}

/// What one reviewer returned, already validated and bounded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceReviewCommentInput {
    pub id: String,
    pub path: Option<String>,
    pub start_line: Option<i64>,
    pub end_line: Option<i64>,
    pub severity: String,
    pub title: String,
    pub body: String,
}

/// The facts admission establishes about a batch, before any reviewer starts.
#[derive(Debug, Clone)]
pub struct WorkspaceReviewAdmission {
    pub batch_id: String,
    pub user_id: String,
    pub thread_id: String,
    pub repository_id: String,
    pub base_commit: String,
    pub head_commit: String,
    pub tree_oid: String,
    pub changed_file_count: i64,
    /// Ordered reviewers as `(run_id, harness_id, model_id, comment_limit)`.
    pub reviewers: Vec<(String, String, String, i64)>,
}
