//! Value types and pure policy for the stable Goal identity.

mod run_phase;
pub mod schedule;
mod slug;

pub use run_phase::{RunOutcome, RunPhase};
pub use slug::{slug_base_from_objective, title_from_objective, GoalSlug, SlugError};
