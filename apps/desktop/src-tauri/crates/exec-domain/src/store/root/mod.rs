mod archive_delete;
mod archive_delete_rows;
mod archive_restore;
mod archive_task_purge;
mod connection;
pub(super) mod errors;
mod harnesses;
mod inactive_worktrees;
mod model_profiles;
pub(super) mod open_error;
mod realtime_usage;
mod reconciliation;
mod repository_observation;
mod repository_user_navigation;
pub(super) mod repository_voice_agent;
pub(super) mod rows;
mod thread_lifecycle;
// [S9 provider] bounded owned worktree enumeration (contracts 12.4); body is root's byte-copied studio_worktrees.rs.
mod threads;
pub(super) mod usage_types;
mod users;
mod workspace_loop_info;
mod workspace_mutation;
mod workspace_queries;
mod workspace_state;
pub(super) mod workspace_types;

pub use repository_user_navigation::RepositoryUserNavigation;
pub use repository_voice_agent::RepositoryVoiceAgent;
pub use users::PublicUser;

#[cfg(test)]
mod inactive_worktrees_tests;

#[cfg(test)]
mod repository_user_navigation_tests;

#[cfg(test)]
mod archive_delete_tests;
#[cfg(test)]
mod archive_restore_tests;
