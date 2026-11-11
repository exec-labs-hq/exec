//! Exec Artifacts native subsystem.
//!
//! Saved source lives in `<worktree>/artifacts/<slug>/`; Exec wiring (versions, local state) in
//! `<worktree>/.exec/artifacts/<slug>/`; unsaved drafts in the worktree's drafts root.
pub mod commands;
mod commit;
mod commit_paths;
mod duplicate;
pub(crate) mod events;
pub mod files;
mod lock;
pub mod manifest;
pub mod mcp;
mod model;
mod mutation;
mod names;
pub mod operations;
mod operations_lifecycle;
mod operations_write;
pub(crate) mod page;
mod recent;
pub mod state;
#[cfg(test)]
mod test_support;
mod transfer;

#[cfg(test)]
mod draft_tests;
#[cfg(test)]
mod explanation_tests;
#[cfg(test)]
mod storage_safety_tests;
