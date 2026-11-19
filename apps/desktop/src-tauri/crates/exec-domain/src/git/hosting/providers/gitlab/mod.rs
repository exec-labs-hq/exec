//! GitLab merge requests use native project-scoped REST calls and explicit provider capabilities.
mod actions;
mod advanced;
mod checks;
mod discussions;
mod files;
mod normalize;
mod position;
mod read;
mod reviewers;
mod support;
mod trust;

pub use actions::action;
pub use advanced::advanced_action;
pub use checks::check_log;
pub use files::file_patch;
pub use read::{page, snapshot};

#[cfg(test)]
mod action_tests;
#[cfg(test)]
mod http_tests;
#[cfg(test)]
mod regression_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod trust_tests;
