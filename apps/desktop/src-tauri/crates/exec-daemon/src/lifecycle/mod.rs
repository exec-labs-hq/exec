//! Bounded Loop lane ownership, engine health, and durable exit evidence.
mod health;
mod lanes;
mod marker;
mod notices;
#[cfg(test)]
mod tests;

pub use health::{HealthFailure, HealthLane, HealthSnapshot, RuntimeHealth};
pub use lanes::{LaneGroup, ShutdownOutcome};
pub use marker::{PreviousExit, ShutdownMarker};
pub use notices::HealthReporter;
