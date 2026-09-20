//! Pure schedule behavior and persisted schedule values for durable Goals.

pub mod calendar;
pub mod notifications;
pub mod outbox;
pub mod runner;
pub mod runtime;
pub mod scheduler;
mod types;

pub use calendar::{from_ms, shortest_interval_seconds, to_ms, MissedOccurrence, ResolvedSchedule};
pub use types::{Schedule, ScheduleError, ScheduleState, ALL_WEEKDAYS};

/// Goals examined per bounded scheduling pass.
pub const GOALS_PER_PASS: i64 = 100;

/// A bounded background pass either completes or reports a finite reason code.
pub type PassOutcome = Result<(), &'static str>;

#[cfg(test)]
mod outbox_claim_tests;
#[cfg(test)]
mod outbox_retry_tests;
#[cfg(test)]
mod outbox_tests;
#[cfg(test)]
mod outbox_tombstone_tests;
#[cfg(test)]
mod runtime_characterization_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod workspace_boundary_tests;
