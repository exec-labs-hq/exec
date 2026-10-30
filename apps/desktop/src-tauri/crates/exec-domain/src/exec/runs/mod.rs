//! Durable per-Run records beneath one worktree's `.exec` directory.

pub mod artifacts;
mod base;
pub(crate) mod identity;
pub mod ignore;
pub(crate) mod materialize;
pub mod report;
pub mod reseat;
pub(crate) mod run_dir;

pub(crate) use base::safe_component;
pub use base::RecordBase;
