//! Supervised subprocess execution for finite and managed desktop work.
//!
//! Every child is isolated into its own process group, both output streams are
//! drained concurrently into bounded tail buffers, and cancellation or a
//! deadline terminates and reaps the complete group.

mod capture;
mod registry;
mod run;
mod termination;
mod types;

pub use registry::{ChildProcessRegistry, TrackedChildGroup};
pub use run::run;
pub use types::{
    ProcessFailure, ProcessFailureKind, ProcessOutput, ProcessProgress, ProcessSpec, ProcessStream,
    ProgressCallback,
};

use std::time::Duration;

use super::OperationCancellation;

const READ_CHUNK_BYTES: usize = 8 * 1024;
const PROGRESS_TEXT_BYTES: usize = 4 * 1024;
const PROGRESS_CHANNEL_CAPACITY: usize = 64;
const EXIT_POLL_INTERVAL: Duration = Duration::from_millis(25);
const PIPE_DRAIN_GRACE: Duration = Duration::from_secs(1);

#[cfg(all(test, unix))]
mod tests;
