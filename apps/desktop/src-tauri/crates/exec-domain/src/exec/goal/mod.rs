//! Durable Goal and Run files beneath one worktree's `.exec/goals` root.

pub mod artifacts;
mod brief;
pub(crate) mod identity;
mod layout;
pub(crate) mod materialize;
pub(crate) mod planning;
pub(crate) mod reconstruct;
pub mod report;
pub mod reseat;
mod run_dir;

pub(crate) use brief::{write_brief, GoalBrief};

#[cfg(test)]
mod planning_tests;
#[cfg(test)]
mod tests;
