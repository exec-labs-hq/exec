//! Git inspection and immutable review-input operations.

mod process;
mod review;
mod status;
#[cfg(test)]
mod tests;
mod types;
mod validation;

pub use types::{ChangeEntry, PlanGitPropagationObservation, PlanGitPropagationState};

pub use process::{current_head, planning_base_stamp, repository_fingerprint};
pub use review::capture::{capture_saved_tree, current_saved_tree};
pub use review::export::{
    export_tree_to_directory, pin_review_tree, resolve_ref, unpin_review_tree,
};
pub use review::range::{review_file_diff, review_patch, review_range};
pub use review::tree::tree_entries;
pub use types::{CapturedTree, ReviewCaptureError, ReviewFileDiff, ReviewRange, TreeEntry};
pub use validation::observe_plan_git_propagation;

pub use process::{
    git, git_output, git_raw, git_spec, missing_object, rev_parse_optional, GIT_READ_OUTPUT_LIMIT,
};
pub use status::{git_review_at, git_status_at};
pub use validation::{file_at_spec, safe_git_ref, safe_relative_path};

#[cfg(test)]
use review::range::parse_raw_diff;
#[cfg(test)]
use review::tree::parse_tree_entries;
#[cfg(test)]
use status::{parse_numstat, parse_status};
#[cfg(test)]
use validation::safe_branch_name;
