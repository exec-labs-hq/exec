//! Read-only Plan Board queries over `.exec/plans`, and Plan-mode provisioning.
//!
//! Plans depend on no Loop, Run, or orchestration code.

mod board;
mod key;
mod provision;

pub use provision::PlanArtifacts;

#[cfg(test)]
#[path = "plans/alias_tests.rs"]
mod alias_tests;
#[cfg(test)]
#[path = "plans/board_tests.rs"]
pub(crate) mod board_tests;
#[cfg(test)]
#[path = "plans/key_tests.rs"]
mod key_tests;
#[cfg(test)]
#[path = "plans/provision_tests.rs"]
mod provision_tests;
