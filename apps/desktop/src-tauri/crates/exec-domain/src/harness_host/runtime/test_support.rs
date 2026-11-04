//! In-process native request peer for cross-crate focused integration fixtures.
use super::*;
use std::sync::atomic::AtomicUsize;
use std::sync::Mutex;

pub type RequestOperations = Arc<Mutex<Vec<(String, String)>>>;

/// Install a fresh detached Host epoch without spawning a provider process.
pub fn install_scripted_peer(
    runtime: &HarnessHostRuntime,
    user_id: &str,
    responses: Vec<Result<HarnessResponse, protocol::HarnessFailure>>,
) -> (Arc<AtomicUsize>, RequestOperations) {
    let (bridge, count, operations) =
        crate::harness_host::bridge::scripted_recording_bridge(responses);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: user_id.into(),
        bridge,
    };
    (count, operations)
}

pub type SendEfforts = Arc<Mutex<Vec<Option<String>>>>;

/// Like `install_scripted_peer`, also exposing each `session.send` effort (never its text).
pub fn install_scripted_peer_with_efforts(
    runtime: &HarnessHostRuntime,
    user_id: &str,
    responses: Vec<Result<HarnessResponse, protocol::HarnessFailure>>,
) -> (RequestOperations, SendEfforts) {
    let (bridge, _, operations, efforts) =
        crate::harness_host::bridge::scripted_recording_bridge_with_efforts(responses);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: user_id.into(),
        bridge,
    };
    (operations, efforts)
}
