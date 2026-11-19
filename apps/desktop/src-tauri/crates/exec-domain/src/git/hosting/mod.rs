//! Repository-scoped GitHub review operations using the person's GitHub CLI account.
mod actions;
mod advanced;
mod checks;
mod create;
mod edit;
mod files;
mod identity;
mod normalize;
mod process;
mod provider_context;
mod provider_router;
mod providers;
mod pull_request_list;
mod query;
mod read;
mod repository;
mod snapshot_types;
mod types;

pub use advanced::PullRequestAdvancedAction;
pub use checks::PullRequestCheckLogRequest;
pub use files::PullRequestFileRequest;
pub use provider_router::{action, advanced_action, check_log, file_patch, page, snapshot};
pub use pull_request_list::{list, PullRequestListRequest};
pub use types::{PullRequestAction, PullRequestPageRequest, PullRequestSnapshot};

#[cfg(test)]
mod tests;

#[cfg(test)]
mod advanced_tests;

#[cfg(test)]
mod review_tests;

#[cfg(test)]
mod provider_availability_tests;
