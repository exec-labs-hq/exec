//! Small in-memory lifecycle manager for user-owned long operations.
//!
//! This is intentionally not a durable job system. It owns cancellation,
//! target exclusivity, progress snapshots, and an exactly-once terminal state
//! only while the desktop process is alive.

mod capability;
mod manager;
pub mod policy;
pub mod process;
mod types;

pub use capability::Operations;
pub use types::{
    OperationCancellation, OperationKind, OperationManager, OperationSnapshot, OperationState,
    StartedOperation, TerminalTransition,
};

impl Default for OperationManager {
    fn default() -> Self {
        Self {
            registry: std::sync::Mutex::new(types::Registry::default()),
            terminal_retention: policy::TERMINAL_RETENTION,
            max_active: policy::MAX_ACTIVE_OPERATIONS,
            max_retained_terminal: policy::MAX_RETAINED_TERMINAL_OPERATIONS,
        }
    }
}

#[cfg(test)]
mod tests;
