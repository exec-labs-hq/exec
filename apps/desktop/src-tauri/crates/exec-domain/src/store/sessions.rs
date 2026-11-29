//! Durable agent session start requests: the queue and the state machine of
//! `agent_start`, so a crash is repaired by reading a row.

mod accept;
mod lease;
mod owned_stop;
mod stop;
mod stop_pages;
mod types;

pub use types::{
    AcceptOutcome, NewStart, StartPatch, StartRequest, StartState, StopOutcome, StopTarget,
};

/// Open requests one person may have at once.
pub const MAX_OPEN_STARTS_PER_USER: i64 = 3;
/// How long a worker owns a request without renewing it.
pub const START_LEASE_MS: i64 = 90_000;

#[cfg(test)]
#[path = "sessions/stop_tests.rs"]
mod stop_tests;
#[cfg(test)]
#[path = "sessions/terminal_tests.rs"]
mod terminal_tests;
#[cfg(test)]
#[path = "sessions/tests.rs"]
mod tests;
