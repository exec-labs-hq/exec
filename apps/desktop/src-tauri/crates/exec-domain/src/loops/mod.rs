//! Value types and pure policy for a Loop's identity and schedule.

pub mod brief;
pub mod failure;
pub mod sanitize;
pub mod schedule;
pub mod settings;
mod slug;

pub use slug::{slug_base_from_name, title_from_objective, LoopSlug, SlugError};
