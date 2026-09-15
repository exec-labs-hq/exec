//! Portable schedule and report behavior for managed Loops.
//!
//! Host startup, authenticated command admission, cloud publication, and OS
//! notifications remain transport adapters until the daemon owns them in M6.

pub mod notifications;
pub mod outbox;
pub mod reaper;
pub mod report;
pub mod runner;
pub mod runtime;
pub mod schedule;
pub mod scheduler;
pub mod starter;
pub mod workers;

/// Loops examined per scheduler and outbox pass.
///
/// The bound keeps work finite for an account with hundreds of Loops. Due work
/// is ordered before the bound is applied, so the next pass continues fairly.
pub const LOOPS_PER_PASS: i64 = 100;

/// A bounded background pass either completes or reports a finite reason code.
pub type PassOutcome = Result<(), &'static str>;
