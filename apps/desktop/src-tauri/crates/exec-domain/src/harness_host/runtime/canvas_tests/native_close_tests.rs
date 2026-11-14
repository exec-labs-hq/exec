use super::super::*;
use super::fixture::fixture;

#[tokio::test]
async fn terminal_host_is_not_absence_proof_for_conversation_cleanup() {
    let fixture = fixture();
    let bridge = match &*fixture.runtime.state.lock().unwrap() {
        RuntimeState::Running { bridge, .. } => bridge.clone(),
        _ => panic!("running fixture"),
    };
    tokio::task::spawn_blocking(move || {
        bridge.shutdown();
        bridge.wait_for_disconnect(Duration::from_secs(5)).unwrap();
        assert!(bridge.is_terminal());
    })
    .await
    .unwrap();
    let result = fixture
        .runtime
        .request_session_close("user-1", "worker-conversation")
        .await;
    assert!(
        result.is_err(),
        "a terminal Host must not synthesize native absence"
    );
}

#[tokio::test]
async fn starting_host_is_not_absence_proof_for_conversation_cleanup() {
    let fixture = fixture();
    *fixture.runtime.state.lock().unwrap() = RuntimeState::Starting;
    assert!(fixture
        .runtime
        .request_session_close("user-1", "worker-conversation")
        .await
        .is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn scoped_ping_retains_cwd_and_capacity_after_eof_until_physical_host_stop() {
    use super::super::operations::connection_check::cleanup::{
        ScopedPingSessionGuard, ScratchDirGuard,
    };
    use super::fixture::{running_bridge, until, StopFacts, StopProof};
    let f = fixture();
    let mut watcher = None;
    let ready = open_scoped_session(
        f.runtime.clone(),
        "user-1".into(),
        "owner".into(),
        "scope".into(),
        f.core.path().to_string_lossy().into_owned(),
        "codex".into(),
        None,
        ScopedSessionKind::MemoryLesson,
        Some(&mut watcher),
    )
    .await
    .unwrap();
    let session_id = ready.binding.session_id;
    let scratch = ScratchDirGuard::create().unwrap();
    let cwd = scratch.0.clone();
    let mut guard = ScopedPingSessionGuard {
        runtime: f.runtime.clone(),
        user_id: "user-1".into(),
        session_id,
        armed: true,
        scratch: Some(scratch),
    };
    let bridge = running_bridge(&f);
    let stop = bridge.stop_witness();
    std::fs::write(f.core.path().join("hold-exit"), b"").unwrap();
    std::fs::write(f.core.path().join("eof"), b"").unwrap();
    until(|| {
        stop.proof()
            == StopProof::Pending(StopFacts {
                process_reaped: false,
                reader_cleaned: true,
            })
    })
    .await;
    assert!(bridge.is_terminal());
    assert!(
        !guard.close().await,
        "logical EOF is not proof that the native host stopped"
    );
    assert!(f.runtime.has_active_scoped_sessions() && cwd.exists());
    assert!(!f.runtime.scoped_session_watchers.lock().unwrap().is_empty());
    tokio::task::spawn_blocking(move || bridge.shutdown())
        .await
        .unwrap();
    assert_eq!(stop.proof(), StopProof::Acknowledged);
    *f.runtime.state.lock().unwrap() = RuntimeState::Vacant;
    assert!(guard.close().await);
    assert!(!f.runtime.has_active_scoped_sessions() && !cwd.exists());
}
