//! `oss_memory_update` is native control: only the local desktop channel may open or close the memory
//! gate. An SSH runner or a remote test peer sends the frame and must change nothing.

use std::sync::atomic::AtomicBool;
use std::sync::mpsc::sync_channel;
use std::sync::Arc;

use serde_json::json;
use tempfile::tempdir;

use super::model::{FrameContext, PrincipalSource};
use super::serve::SubscriptionState;
use crate::memory::OssMemoryGate;
use crate::supervise::Shutdown;
use crate::transport::policy::ConnectionClass;
use crate::transport::stream::StreamRequests;

fn deliver(class: ConnectionClass, openrouter_configured: bool, gate: Arc<OssMemoryGate>) {
    let root = tempdir().unwrap();
    let mut daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    daemon.services.oss_memory_gate = gate;
    let (controls, _controls_rx) = sync_channel(8);
    let (session_ends, _ends_rx) = sync_channel(8);
    let (jobs, _jobs_rx) = sync_channel(8);
    let shutdown = Shutdown::new();
    let stream_requests = StreamRequests::new();
    let context = FrameContext {
        controls: &controls,
        session_ends: &session_ends,
        terminal_delivery_failed: Arc::new(AtomicBool::new(false)),
        jobs: &jobs,
        services: &daemon.services,
        connection_id: "conn-oss",
        subscriber_id: "sub-oss",
        principal: PrincipalSource::LocalSession,
        class,
        shutdown: shutdown.as_ref(),
        stream_requests: stream_requests.as_ref(),
    };
    let frame = json!({"t": "oss_memory_update", "openrouter_configured": openrouter_configured});
    super::frames::handle(frame, &context, true, &SubscriptionState::new()).unwrap();
}

#[test]
fn only_the_local_native_channel_can_open_or_close_the_memory_gate() {
    let gate = OssMemoryGate::new(true, false);
    deliver(ConnectionClass::LocalNative, true, gate.clone());
    assert!(gate.is_enabled(), "the local channel opens the gate");
    deliver(ConnectionClass::LocalNative, false, gate.clone());
    assert!(!gate.is_enabled(), "and closes it again");
}

#[test]
fn ssh_runner_and_remote_test_connections_cannot_change_the_memory_gate() {
    for class in [ConnectionClass::SshRunner, ConnectionClass::RemoteTest] {
        let closed = OssMemoryGate::new(true, false);
        deliver(class, true, closed.clone());
        assert!(!closed.is_enabled(), "{class:?} must not open the gate");

        let open = OssMemoryGate::new(true, true);
        deliver(class, false, open.clone());
        assert!(open.is_enabled(), "{class:?} must not close the gate");
    }
}
