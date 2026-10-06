//! Read-only review report queries over `.exec/reviews`.
//!
//! Reviews depend on no Loop, Run, or orchestration code.

mod reports;

pub use reports::{PlanReviews, WorkspaceReviews};

#[cfg(test)]
#[path = "reviews/reports_tests.rs"]
mod reports_tests;
