//! Pure schedule behavior and persisted schedule values for durable Loops.

pub mod calendar;
pub mod notifications;
pub mod runner;
pub mod runtime;
pub mod scheduler;
mod types;

pub use calendar::{from_ms, shortest_interval_seconds, to_ms, MissedOccurrence, ResolvedSchedule};
pub use types::{Schedule, ScheduleError, ScheduleState, ALL_WEEKDAYS, MAX_TIMES_PER_DAY};

/// Loops examined per bounded scheduling pass.
pub const LOOPS_PER_PASS: i64 = 100;

/// A bounded background pass either completes or reports a finite reason code.
pub type PassOutcome = Result<(), &'static str>;

#[cfg(test)]
mod runtime_characterization_tests;
#[cfg(test)]
mod scheduler_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod workspace_boundary_tests;
