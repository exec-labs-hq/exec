//! Review coordination types and process-local lifecycle registry.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

use crate::git::ChangeEntry;
use crate::paths::ReviewBatchPaths;

/// What a workspace admission resolved before any disk work began.
pub struct WorkspaceAdmissionRequest {
    pub batch_id: String,
    pub thread_id: String,
    pub user_id: String,
    pub worktree_path: PathBuf,
    pub repository_id: String,
    pub base_branch: String,
    pub reviewers: Vec<ReviewerSelection>,
    /// Whether the person confirmed this submission after being shown tracked
    /// paths that look like credentials. Per batch, never remembered: the risk
    /// belongs to a set of files, not to a provider.
    pub secrets_acknowledged: bool,
}

/// Why a review could not be delivered, as a closed, non-sensitive vocabulary.
///
/// No code path converts arbitrary provider or process output into user-facing
/// text. Every refusal the person can see is one of these, and each maps to
/// exactly one sentence in the renderer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewReason {
    HarnessUnavailable,
    CapacityUnavailable,
    SessionLost,
    TimedOut,
    OutputInvalid,
    OutputTooLarge,
    InputMismatch,
    Stopped,
    Interrupted,
}

impl ReviewReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::HarnessUnavailable => "review_harness_unavailable",
            Self::CapacityUnavailable => "review_capacity_unavailable",
            Self::SessionLost => "review_session_lost",
            Self::TimedOut => "review_timed_out",
            Self::OutputInvalid => "review_output_invalid",
            Self::OutputTooLarge => "review_output_too_large",
            Self::InputMismatch => "review_input_mismatch",
            Self::Stopped => "review_stopped",
            Self::Interrupted => "review_interrupted",
        }
    }

    /// Stop is the person's own decision, so it settles as `stopped` rather than
    /// as a failure wearing a reason code.
    pub fn run_state(self) -> &'static str {
        match self {
            Self::Stopped => "stopped",
            _ => "failed",
        }
    }

    /// Map a validator's internal verdict onto the closed public vocabulary.
    /// The validator's own strings are diagnostic detail and never reach a
    /// person.
    pub fn from_validation(code: &str) -> Self {
        match code {
            "output_too_large" => Self::OutputTooLarge,
            "stale_revision" | "identity_mismatch" => Self::InputMismatch,
            _ => Self::OutputInvalid,
        }
    }
}

/// One reviewer in a submission, as the renderer selected it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewerSelection {
    pub run_id: String,
    pub harness_id: String,
    pub model_id: String,
}

/// What a start command answers with, synchronously.
///
/// It is an acknowledgement, not a result. The batch may not exist yet: the
/// operation id is how the caller observes whether it ever will.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewAdmissionAccepted {
    pub operation_id: String,
}

/// The observable state of one admission.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewOperationStatus {
    pub operation_id: String,
    pub batch_id: String,
    /// `requested` | `preparing` | `admitted` | `failed`.
    pub phase: String,
    /// Whether the phase is an answer. A caller that missed the event polls
    /// until this is true and then stops, so nothing polls forever.
    pub settled: bool,
    pub reason_code: Option<String>,
}

/// A review finding's source, always reconstructed from the immutable Git
/// objects the reviewer saw. Missing source is a normal result: comments may
/// outlive a pruned capture or intentionally have no file anchor.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorkspaceReviewFindingView {
    Diff {
        change: ChangeEntry,
        original: String,
        modified: String,
        language: String,
        current_tree_oid: Option<String>,
    },
    Unavailable {
        current_tree_oid: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewChanged {
    pub scope: &'static str,
    pub scope_id: String,
    pub batch_id: String,
    pub run_id: Option<String>,
    /// `admitted` | `failed` | `running` | `settled`.
    pub phase: &'static str,
}

/// A run this process currently owns.
pub struct LiveRun {
    pub batch_id: String,
    /// Whose review this is. Recorded so a sign-out can stop the outgoing
    /// account's reviewers without stopping anyone else's.
    pub user_id: String,
    /// Firing this is the whole of Stop. The run's own task closes its session
    /// and settles it, so no other code path can settle a run it does not own.
    pub stop: Option<oneshot::Sender<()>>,
}

/// Everything a workspace run needs to execute, resolved once during admission.
#[derive(Clone)]
pub struct WorkspaceRunContext {
    pub batch_id: String,
    pub thread_id: String,
    pub user_id: String,
    /// The registered worktree. Used only to unpin the captured tree during
    /// cleanup. It is never handed to a reviewer and never enters a prompt.
    pub worktree_path: PathBuf,
    pub tree_oid: String,
    /// Paths the reviewed range changed, for validating comment anchors.
    pub changed_paths: Arc<HashSet<String>>,
    pub paths: ReviewBatchPaths,
}

/// Everything a plan run needs to execute, resolved once during admission.
#[derive(Clone)]
pub struct PlanRunContext {
    pub organization_id: String,
    pub plan_id: String,
    pub slug: String,
    pub root: PathBuf,
    pub relative_path: String,
    pub plan_revision_id: String,
    pub plan_digest: String,
    pub user_id: String,
}
