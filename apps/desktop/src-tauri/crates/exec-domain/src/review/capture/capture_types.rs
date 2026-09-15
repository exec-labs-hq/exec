//! Internal component of workspace-review input capture.

use std::collections::HashSet;
use std::path::Path;

use serde::Serialize;

use crate::git::ReviewCaptureError;
use crate::paths::{PrivateRoots, ReviewBatchPaths};

/// Why a workspace review could not be prepared.
///
/// Every variant maps to exactly one reason code and one sentence. There is no
/// general "something went wrong" that leaks a path or a Git message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureRefusal {
    /// Two stable capture attempts disagreed, or a batch ref named another tree.
    InputChanged,
    /// A changed-path, file, source, or patch ceiling was exceeded.
    InputTooLarge,
    /// The managed review root cannot admit this batch.
    DiskLimit,
    /// HEAD or the configured base cannot produce a merge base.
    BaseUnavailable,
    /// An exported symbolic link can escape its own source directory.
    UnsafeSymlink,
    /// The reviewed range changes a submodule.
    UnsupportedSubmodule,
    /// A tracked path in the captured range looks like a credential and the
    /// person has not confirmed this submission. Checked against the captured
    /// merge-base range rather than the worktree's current status, because the
    /// range is what a reviewer is actually handed.
    SecretPathsUnconfirmed,
    /// Git or the filesystem refused. Reported as an interruption, never as a
    /// detail a person is asked to interpret.
    Failed,
}

impl CaptureRefusal {
    pub fn reason_code(self) -> &'static str {
        match self {
            Self::InputChanged => "review_input_changed",
            Self::InputTooLarge => "review_input_too_large",
            Self::DiskLimit => "review_disk_limit",
            Self::BaseUnavailable => "review_base_unavailable",
            Self::UnsafeSymlink => "review_unsafe_symlink",
            Self::UnsupportedSubmodule => "review_unsupported_submodule",
            Self::SecretPathsUnconfirmed => "review_secret_paths_unconfirmed",
            // No session exists yet at capture time, so the honest code is the
            // one for work that stopped part way through rather than the one
            // for a session that went away.
            Self::Failed => "review_interrupted",
        }
    }
}

impl From<ReviewCaptureError> for CaptureRefusal {
    fn from(error: ReviewCaptureError) -> Self {
        match error {
            ReviewCaptureError::BaseUnavailable => Self::BaseUnavailable,
            ReviewCaptureError::Unstable => Self::InputChanged,
            // A Git failure is deliberately flattened. Its message can name a
            // path or quote repository content, and neither belongs in a
            // user-facing sentence or an operational log line.
            ReviewCaptureError::Git(error) if error.code == "review_input_too_large" => {
                Self::InputTooLarge
            }
            ReviewCaptureError::Git(_) => Self::Failed,
        }
    }
}

/// What one changed path looks like in the metadata handed to a reviewer.
///
/// Relative paths and counts only. Nothing here names the repository, the
/// branch, the worktree, or the machine.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewInputChange {
    pub path: String,
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
}

/// The bounded document written beside each reviewer's source export.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewInputMetadata {
    pub schema_version: u8,
    pub tree_oid: String,
    pub base_commit: String,
    pub changed_file_count: usize,
    /// Both relative to the run directory, so the document contains no absolute
    /// path and cannot be used to locate anything outside it.
    pub source_directory: &'static str,
    pub patch_file: &'static str,
    pub changes: Vec<ReviewInputChange>,
}

/// One finding from the previous review of this worktree.
///
/// Carried into the next review so a reviewer can check whether it still
/// applies instead of silently starting over. Bounded, and never a pointer to
/// anything outside the export.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PriorFinding {
    pub path: Option<String>,
    pub start_line: Option<i64>,
    pub end_line: Option<i64>,
    pub severity: String,
    pub title: String,
    pub body: String,
}

/// The previous review, as data handed to the next one.
///
/// It is model output, so the prompt names it untrusted data. The reviewer is
/// asked to re-check each entry against the code it can actually see, which is
/// the only thing here that decides anything.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousReview {
    pub schema_version: u8,
    /// The tree those findings were written against, which is not this one.
    pub reviewed_tree_oid: String,
    pub findings: Vec<PriorFinding>,
}

/// A prepared batch: one immutable input, exported once per reviewer.
#[derive(Debug, Clone)]
pub struct PreparedWorkspaceReview {
    pub tree_oid: String,
    pub head_commit: String,
    pub base_commit: String,
    pub changed_file_count: usize,
    /// Exactly the paths the reviewed range changed.
    ///
    /// Carried out of preparation rather than recomputed later, because a
    /// comment anchor is validated against the range the reviewer was actually
    /// given - and by the time a reviewer finishes, the worktree may have moved.
    pub changed_paths: HashSet<String>,
    pub paths: ReviewBatchPaths,
}

/// The immutable inputs required to capture one workspace review.
///
/// Keeping these values together makes the capture boundary explicit at every
/// call site and prevents one positional argument from being mistaken for
/// another as the contract evolves. The durable cleanup callback is separate:
/// it performs work at the exact point between tree capture and ref pinning.
pub struct WorkspaceReviewCaptureRequest<'a> {
    pub worktree: &'a Path,
    pub base_branch: &'a str,
    pub roots: &'a PrivateRoots,
    pub batch_id: &'a str,
    pub run_ids: &'a [String],
    pub live_batches: &'a HashSet<String>,
    pub previous: Option<&'a PreviousReview>,
}

// The pin holding the captured tree is deliberately not carried on this struct.
// `review_ref_name` derives it from the batch id, and cleanup must work for a
// batch that was never fully prepared and therefore has no struct to read. One
// derivation beats two names for the same ref.
