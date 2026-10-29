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
