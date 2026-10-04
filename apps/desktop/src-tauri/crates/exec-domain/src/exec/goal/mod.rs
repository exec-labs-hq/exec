//! Durable Goal and Run files beneath one worktree's `.exec/goals` root.

// Slice 1 establishes the on-disk contract before a later slice wires Goal
// admission. Keeping this surface crate-private avoids publishing an API early.
#![allow(dead_code)]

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
