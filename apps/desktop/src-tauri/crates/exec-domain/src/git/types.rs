use std::path::PathBuf;

use serde::Serialize;

use crate::reliability::ServiceError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanGitPropagationState {
    NotCommitted,
    CommittedNotShared,
    Shared,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanGitPropagationObservation {
    pub confirmed_blob: String,
    pub observed_head_commit: Option<String>,
    pub committed_here: bool,
    pub shared: bool,
    pub state: PlanGitPropagationState,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEntry {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_path: Option<String>,
    pub status: char,
    pub additions: u64,
    pub deletions: u64,
}
/// Why an input could not be captured.
///
/// Deliberately three cases, not one. "Your comparison branch is unavailable"
/// and "your changes moved while we looked" are different problems with
/// different recovery, and neither is an internal fault.
#[derive(Debug)]
pub enum ReviewCaptureError {
    /// HEAD or the configured base cannot produce a merge base.
    BaseUnavailable,
    /// Two consecutive captures disagreed, twice. Something is actively writing.
    Unstable,
    /// Git itself refused. Not a review-specific condition.
    Git(ServiceError),
}

impl From<ServiceError> for ReviewCaptureError {
    fn from(error: ServiceError) -> Self {
        Self::Git(error)
    }
}

/// One immutable capture of saved worktree content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapturedTree {
    pub head_commit: String,
    /// Git's own content identity for the capture. The sole review input id.
    pub tree_oid: String,
    pub merge_base: String,
    /// The temporary index whose `write-tree` produced `tree_oid`.
    ///
    /// Retained rather than discarded because the export reuses it. Exporting
    /// from the same index that produced the accepted tree is what makes the
    /// exported bytes provably the captured bytes; re-staging would open a
    /// window for the worktree to move in between.
    pub index_path: PathBuf,
}
/// One entry of a captured tree, as Git reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeEntry {
    /// Git's six-digit mode. `120000` is a symbolic link and `160000` is a
    /// submodule; both need handling an ordinary blob does not.
    pub mode: String,
    pub size: u64,
    pub path: String,
}

impl TreeEntry {
    pub fn is_symlink(&self) -> bool {
        self.mode == "120000"
    }
}
/// What changed between the merge base and the captured tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReviewRange {
    pub changes: Vec<ChangeEntry>,
    /// Whether any changed entry is a Git submodule.
    ///
    /// A source-only export cannot truthfully provide a submodule's reviewed
    /// content, so admission refuses rather than handing a reviewer an empty
    /// directory and letting it report a deletion that did not happen.
    pub touches_submodule: bool,
}

/// The two source versions for one file in a previously captured review.
///
/// This is intentionally built from the batch's immutable Git objects instead
/// of the live worktree. A finding must always open the exact code its reviewer
/// read, including branch commits that no longer appear in ordinary status.
#[derive(Debug, Clone)]
pub struct ReviewFileDiff {
    pub change: ChangeEntry,
    pub original: String,
    pub modified: String,
}
