//! Logging for the engine run mode.
//!
//! Logging starts here, not in `main`, so `--version` and `--help` leave no log
//! file behind. Only lifecycle transitions are logged: nothing in a real-time
//! audio callback may log.

use crate::protocol::PROTOCOL_VERSION;

/// Initializes logging, records the start, then runs the engine.
pub fn run(loopback: bool, engine: impl FnOnce(bool) -> i32) -> i32 {
    exec_runtime_logging::init("audiod");
    tracing::info!(
        target: "engine",
        version = env!("CARGO_PKG_VERSION"),
        protocol = PROTOCOL_VERSION,
        loopback,
        "audio engine starting"
    );
    engine(loopback)
}
