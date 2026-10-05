//! Read-only Plan Board queries over `.exec/plans`.
//!
//! Plans depend on no Loop, Run, or orchestration code.

mod board;

#[cfg(test)]
#[path = "plans/board_tests.rs"]
pub(crate) mod board_tests;
