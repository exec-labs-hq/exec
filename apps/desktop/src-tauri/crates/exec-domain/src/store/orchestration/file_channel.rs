//! Durable facts used by the file control plane.
//!
//! This module owns only persistence and projections.  Parsing, signatures,
//! filesystem polling, and command authorization remain daemon concerns.

mod cancellation;
mod control_run;
mod parent_mailbox;
mod requests;
mod status;
mod workers;

pub(crate) use cancellation::create_terminal_descendant_stop_operation;
pub use cancellation::{
    StopOperation, StopOperationCause, StopOperationStart, StopPreview, StopScope, StopTarget,
    StopTargetKind, STOP_OPERATION_STALE,
};
pub use control_run::{ControlRun, ControlRunRequest};
pub use parent_mailbox::{DirectParentWakeCandidate, ParentMailboxWake};
pub use requests::ProcessedRequestWrite;
pub use status::WorkerStatusMirror;
pub use workers::{FileChannelWorker, FileChannelWorktree, SettledFileChannelRun, WorkerRole};

#[cfg(test)]
#[path = "file_channel/cancellation_tests.rs"]
mod cancellation_tests;
#[cfg(test)]
#[path = "file_channel/control_run_tests.rs"]
mod control_run_tests;
#[cfg(test)]
mod tests;
