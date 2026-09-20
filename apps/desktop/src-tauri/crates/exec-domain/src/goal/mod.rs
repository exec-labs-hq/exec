//! Value types and pure policy for the stable Goal identity.

mod key;
mod lane;
pub mod schedule;
mod slug;

pub use key::{next_goal_key, GoalKey, KeyAllocationError, KeyPrefix, KeyPrefixError};
pub use lane::{lane, GoalLane, RunOutcome, RunPhase, RunState};
pub use slug::{slug_base_from_objective, title_from_objective, GoalSlug, SlugError};
