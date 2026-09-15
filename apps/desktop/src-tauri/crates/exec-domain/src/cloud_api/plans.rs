//! Typed cadence-plan calls and the finite Tauri commands that expose them.
//!
//! The cloud service owns authorization and plan policy.
//! This layer validates path identifiers, then uses the one bounded client.
//! Disk is the content truth, and projectors call the internal helpers only
//! after publishing or reading the corresponding local files.

mod ai_review;
pub mod models;
mod projector;
pub mod validation;

pub use ai_review::{ingest_ai_review, mark_ai_review_run_running, start_ai_review_batch};
pub use models::{AIReviewBatchReviewer, AIReviewCommentPayload};
pub use projector::{confirm_plan, observe_task};

#[cfg(test)]
mod tests;
