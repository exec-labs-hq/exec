//! Desktop-facing re-export of portable operation lifecycle and process supervision.
//!
//! Operation commands are served by `execd`. The shell only still names the
//! process-supervision types (used by the retained Harness Host configuration
//! path and integration tests).

#[allow(unused_imports)]
pub use exec_domain::operation::{
    policy, process, OperationCancellation, OperationKind, OperationManager, OperationSnapshot,
    OperationState, Operations,
};
