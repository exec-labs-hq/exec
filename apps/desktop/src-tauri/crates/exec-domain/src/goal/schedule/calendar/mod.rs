//! Local wall-clock schedules resolve to stable UTC occurrence identities.

mod interval;
mod resolve;
mod time;
mod types;

pub use interval::shortest_interval_seconds;
pub use time::{from_ms, to_ms};
pub use types::{MissedOccurrence, ResolvedSchedule};

#[cfg(test)]
mod tests;
