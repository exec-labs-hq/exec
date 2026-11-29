//! Value types and pure policy for a Loop's identity and schedule.

pub mod brief;
pub mod failure;
pub mod failure_classify;
pub mod plan_progress;
pub mod sanitize;
pub mod schedule;
pub mod settings;
mod slug;
pub mod verdict;

pub use settings::{IsolationMode, DEFAULT_SANDBOX_PROFILE};
pub use slug::{slug_base_from_name, title_from_objective, LoopSlug, SlugError};
