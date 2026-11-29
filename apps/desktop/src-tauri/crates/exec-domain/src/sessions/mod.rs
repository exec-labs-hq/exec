//! Starting and stopping agent sessions as durable, idempotent requests.
//!
//! A start is a row, not a call: the table is the queue and the state machine,
//! so a crash is repaired by reading it. Loops use this to start the agent of a
//! Run, and later work can use it for any host-started session.

pub mod effects;
pub mod requirements;
pub mod service;
pub mod spec;
pub mod worker;
pub use spec::RunIsolationSpec;

#[cfg(any(test, feature = "test-support"))]
pub mod fake_effects;
#[cfg(test)]
mod service_tests;
#[cfg(test)]
mod worker_failure_tests;
#[cfg(test)]
mod worker_fixtures;
#[cfg(test)]
mod worker_tests;

#[cfg(test)]
mod worker_auth_tests;

#[cfg(test)]
mod stop_retry_tests;

#[cfg(test)]
mod stop_fairness_tests;
