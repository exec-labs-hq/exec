//! Git inspection.

pub mod hosting;
mod process;
mod status;
#[cfg(test)]
mod tests;
mod types;
mod validation;
mod workspace_actions;
#[cfg(test)]
mod workspace_branch_tests;
mod workspace_compare;
mod workspace_diff;
mod workspace_history;
#[cfg(test)]
mod workspace_history_tests;
mod workspace_history_types;
mod workspace_initialize;
#[cfg(test)]
mod workspace_initialize_tests;
mod workspace_lock;
mod workspace_process;
mod workspace_repository;
mod workspace_revision;
#[cfg(test)]
mod workspace_revision_tests;
#[cfg(test)]
mod workspace_safety_tests;
mod workspace_status;
#[cfg(test)]
mod workspace_tests;
mod workspace_types;

pub use workspace_actions::workspace_action;
pub use workspace_compare::workspace_compare;
pub use workspace_diff::workspace_diff;
pub use workspace_history::{workspace_commit_diff, workspace_history};
pub use workspace_history_types::{
    WorkspaceCommitDiffRequest, WorkspaceCompareRequest, WorkspaceComparison,
    WorkspaceHistoryCommit, WorkspaceHistoryPage, WorkspaceHistoryRequest,
};
pub use workspace_status::workspace_snapshot;
pub use workspace_types::{WorkspaceAction, WorkspaceOperation, WorkspaceSnapshot};

pub use types::ChangeEntry;

pub use process::{current_head, planning_base_stamp, repository_fingerprint};
pub use process::{
    git, git_output, git_raw, git_spec, missing_object, rev_parse_optional, GIT_READ_OUTPUT_LIMIT,
};
pub use status::{git_review_at, git_status_at};
pub use validation::{file_at_spec, safe_git_ref, safe_relative_path};

#[cfg(test)]
use status::{parse_numstat, parse_status};
