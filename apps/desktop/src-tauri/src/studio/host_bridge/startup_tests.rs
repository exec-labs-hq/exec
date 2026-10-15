use super::startup_fixture::StartupFixture;
use super::startup_hooks::StartupPoint;
use super::*;

#[tokio::test]
async fn abort_and_account_fence_keep_the_actual_pre_spawn_worker_admitted() {
    retained_startup(StartupPoint::BeforeSpawn).await;
}

#[tokio::test]
async fn abort_and_account_fence_keep_the_captured_child_admitted_before_ready() {
    retained_startup(StartupPoint::Retained).await;
}

async fn retained_startup(point: StartupPoint) {
    let mut fixture = StartupFixture::held(point);
    let owner = fixture.host.clone();
    let caller = tokio::spawn(async move { owner.ensure(1, Deadline::command()).await });
    fixture.reached().await;
    let captured = fixture.host.capture_current();
    let captured_before_ready = captured
        .as_ref()
        .is_some_and(|connection| !connection.is_ready());
    caller.abort();
    let cancelled = matches!(caller.await, Err(error) if error.is_cancelled());
    fixture.host.fence(2, false);
    let boot_retained = fixture.host.boot.try_lock().is_err();
    let startup_visible = fixture.host.has_started();
    fixture.release();
    let previous = fixture.retained().await;
    let stopped_automatically = previous.wait_for_exit(Duration::from_secs(2)).await;
    if !stopped_automatically {
        previous.fail(errors::unavailable());
    }
    assert!(
        previous.wait_for_exit(Duration::from_secs(4)).await,
        "fixture cleanup must confirm its exact child exit"
    );
    tokio::time::timeout(Duration::from_secs(4), fixture.host.wait_stopped())
        .await
        .unwrap();
    // Broken before-source is physically cleaned before raising its runtime RED.
    assert!(cancelled);
    if point == StartupPoint::Retained {
        assert!(
            captured_before_ready,
            "capture must precede readiness and remain independent of it"
        );
    }
    assert!(
        boot_retained,
        "caller retirement must not free actual startup work"
    );
    assert!(
        startup_visible,
        "quit must see actual startup even before a ready result"
    );
    assert!(
        stopped_automatically,
        "account fence must stop the exact retained child without fixture intervention"
    );
    assert!(fixture.host.boot.try_lock().is_ok());
    assert!(fixture.host.capture_current().is_none());
    assert!(
        !fixture.events.lock().unwrap().iter().any(|event| {
            event.get("name").and_then(Value::as_str) == Some("native.host")
                && event.pointer("/data/state").and_then(Value::as_str) == Some("ready")
        }),
        "late old-account readiness must never be published"
    );
    let current = fixture.host.ensure(2, Deadline::command()).await.unwrap();
    assert!(current.is_ready());
    fixture.host.fence(2, true);
    fixture.host.shutdown(Duration::from_secs(1)).await;
    let cleanup = tokio::time::timeout(Duration::from_secs(4), fixture.host.wait_stopped()).await;
    assert!(
        cleanup.is_ok(),
        "cleanup state: boot_locked={} captured={} exited={} closed={} generation={}",
        fixture.host.boot.try_lock().is_err(),
        fixture.host.capture_current().is_some(),
        current.has_exited(),
        fixture.host.closed.load(Ordering::Acquire),
        fixture.host.generation()
    );
    assert!(current.has_exited());
}

#[tokio::test]
async fn unavailable_launch_remains_lazy_without_a_child_or_startup_owner() {
    let host = HostBridge::new(Err(errors::unavailable()), 1, Arc::new(|_, _| {}));
    assert!(!host.has_started());
    assert!(host.ensure(1, Deadline::command()).await.is_err());
    assert!(!host.has_started());
    assert!(host.capture_current().is_none());
}
