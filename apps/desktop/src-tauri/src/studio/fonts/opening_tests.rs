use super::startup_tests::Fixture;
use super::*;

#[tokio::test]
async fn actual_joined_preparations_record_separate_waits_without_repeating_owners() {
    let fixture = Fixture::held();
    let catalog = fixture.catalog.clone();
    let host = fixture.host.clone();
    let mut caller = tokio::spawn(async move {
        let mut observation = FontObservation::observed();
        let result = catalog
            .prepare(
                &host,
                1,
                Deadline::command(),
                Arc::new(tokio::sync::Semaphore::new(1)),
                &mut observation,
            )
            .await;
        (result, observation.preparation())
    });
    let spawned = fixture.spawned().await;
    fixture.release_host();
    let ready = tokio::time::timeout(Duration::from_secs(2), async {
        while fixture
            .host
            .current_connection(1, fixture.host.generation())
            .is_none()
        {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .is_ok();
    let still_waiting_for_scan = !caller.is_finished();
    tokio::time::sleep(Duration::from_millis(40)).await;
    let scanned = Arc::new(ScannedFonts {
        directory: fixture.directory.clone(),
        files: Vec::new(),
        families: json!([]),
    });
    fixture.finish_scan(Ok(scanned.clone()));
    let result = tokio::time::timeout(Duration::from_secs(2), &mut caller).await;
    if !caller.is_finished() {
        caller.abort();
        let _ = caller.await;
    }
    fixture.settle().await;
    assert!(spawned && ready && still_waiting_for_scan);
    let (result, times) = result.unwrap().unwrap();
    let (connection, returned) = result.unwrap();
    assert!(connection.has_exited());
    assert!(Arc::ptr_eq(&returned, &scanned));
    let [host_ms, font_ms] =
        times.expect("actual joined preparations must record their separate waits");
    assert!(host_ms.is_finite() && host_ms >= 0.0);
    assert!(font_ms.is_finite() && font_ms > host_ms);
    assert_eq!(*fixture.catalog.installed.lock().await, None);
}

#[tokio::test]
async fn actual_preparation_with_an_inert_observer_has_no_timing_result() {
    let fixture = Fixture::held();
    let scanned = Arc::new(ScannedFonts {
        directory: fixture.directory.clone(),
        files: Vec::new(),
        families: json!([]),
    });
    fixture.finish_scan(Ok(scanned.clone()));
    fixture.release_host();
    let mut observation = FontObservation::inert();
    let result = fixture
        .catalog
        .prepare(
            &fixture.host,
            1,
            Deadline::command(),
            Arc::new(tokio::sync::Semaphore::new(1)),
            &mut observation,
        )
        .await;
    fixture.settle().await;
    let (connection, returned) = result.unwrap();
    assert!(connection.has_exited());
    assert!(Arc::ptr_eq(&returned, &scanned));
    assert!(observation.preparation().is_none());
}

#[tokio::test]
async fn actual_failed_scan_never_completes_a_font_installation_observation() {
    let fixture = Fixture::held();
    fixture.finish_scan(Err(errors::invalid()));
    let mut observation = FontObservation::observed();
    let result = fixture
        .catalog
        .prepare(
            &fixture.host,
            1,
            Deadline::command(),
            Arc::new(tokio::sync::Semaphore::new(1)),
            &mut observation,
        )
        .await;
    fixture.settle().await;
    assert!(result.is_err_and(|error| error.code == "invalid_arguments"));
    assert!(observation.preparation().is_none());
    assert_eq!(*fixture.catalog.installed.lock().await, None);
}
