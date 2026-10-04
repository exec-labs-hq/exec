//! Git inspection.

mod process;
mod status;
#[cfg(test)]
mod tests;
mod types;
mod validation;

pub use types::ChangeEntry;

pub use process::{current_head, planning_base_stamp, repository_fingerprint};
pub use process::{
    git, git_output, git_raw, git_spec, missing_object, rev_parse_optional, GIT_READ_OUTPUT_LIMIT,
};
pub use status::{git_review_at, git_status_at};
pub use validation::{file_at_spec, safe_git_ref, safe_relative_path};

#[cfg(test)]
use status::{parse_numstat, parse_status};
