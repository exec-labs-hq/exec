//! Value types and pure policy for the stable Goal identity.

mod key;
mod run_phase;
pub mod schedule;
mod slug;

pub use key::{next_goal_key, GoalKey, KeyAllocationError, KeyPrefix, KeyPrefixError};
pub use run_phase::{RunOutcome, RunPhase};
pub use slug::{slug_base_from_objective, title_from_objective, GoalSlug, SlugError};
