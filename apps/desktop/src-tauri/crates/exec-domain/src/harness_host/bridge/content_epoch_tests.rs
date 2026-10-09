//! EOF cleanup must include every content callback admitted by the old epoch.
use super::*;

#[tokio::test]
async fn epoch_recovery_drains_admitted_content_before_disconnect_recovery() {
    let observer = Arc::new(RecordingObserver::default());
    observer.block_content.store(true, Ordering::SeqCst);
    let shared = shared_with(observer.clone());
    shared.observe_binding_generation("conversation-1", 1);
    shared
        .active_turns
        .lock()
        .unwrap()
        .insert("conversation-1".into(), "turn-1".into());
    assert!(shared.dispatch_content(content_open_message(1, "turn-1")));
    tokio::time::timeout(Duration::from_secs(2), async {
        while observer.content_requests.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    super::epoch_recovery_tests::spawn_ended_reader(shared.clone()).await;
    tokio::time::timeout(Duration::from_secs(2), async {
        while !shared.terminal.load(Ordering::Acquire) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let premature = observer.disconnects.load(Ordering::SeqCst) != 0;
    *observer.content_release.0.lock().unwrap() = true;
    observer.content_release.1.notify_all();
    tokio::time::timeout(Duration::from_secs(2), async {
        while observer.disconnects.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    shared.writer.begin_close();
    assert!(
        !premature,
        "old admitted content must finish before crash recovery scans ingests"
    );
}
