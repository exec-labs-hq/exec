//! Admission cancellation must retire local watcher and capacity ownership.
use super::*;

#[tokio::test]
async fn cancelled_scoped_open_releases_capacity_and_watcher() {
    let root = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let (bridge, _, operations) = crate::harness_host::bridge::scripted_recording_bridge(vec![]);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let mut watcher = None;
    let mut opening = Box::pin(open_scoped_session(
        runtime.clone(),
        "user-1".into(),
        "owner-1".into(),
        "scope-1".into(),
        root.path().to_string_lossy().into_owned(),
        "codex".into(),
        None,
        ScopedSessionKind::MemoryLesson,
        Some(&mut watcher),
    ));
    tokio::select! {
        result = &mut opening => panic!("open unexpectedly completed: {result:?}"),
        _ = async {
            while !operations.lock().unwrap().iter().any(|(_, op)| op == "session.create") {
                tokio::task::yield_now().await;
            }
        } => {}
    }
    *runtime.state.lock().unwrap() = RuntimeState::Starting;
    drop(opening);
    assert!(
        runtime.has_active_scoped_sessions(),
        "cancelled admission must retain capacity until close is proved"
    );
    assert!(!crate::store::backup::BackupActivityProbe::backup_is_safe(
        runtime.as_ref()
    ));
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert!(
        runtime.has_active_scoped_sessions(),
        "failed close cannot retire admission"
    );
    assert!(!runtime.scoped_session_watchers.lock().unwrap().is_empty());
    *runtime.state.lock().unwrap() = RuntimeState::Vacant;
    tokio::time::timeout(Duration::from_secs(2), async {
        while runtime.has_active_scoped_sessions() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("proven close must release admission");
    assert!(runtime.scoped_session_watchers.lock().unwrap().is_empty());
    assert!(crate::store::backup::BackupActivityProbe::backup_is_safe(
        runtime.as_ref()
    ));
}
