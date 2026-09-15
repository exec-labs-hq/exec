//! Portable catalog, discovery, and resume validation for coding-agent sessions.

pub mod catalog;
pub mod continuation;
pub mod index;
pub mod integrations;
pub mod providers;
pub mod repository_match;
pub mod resume;
pub mod service;
#[cfg(test)]
mod tests;
pub mod types;
pub mod usage;

pub use service::{AgentSessionService, ContinuationDestination, ContinuationTicket};
pub use usage::{CodingHarnessUsageReport, CodingHarnessUsageService};
