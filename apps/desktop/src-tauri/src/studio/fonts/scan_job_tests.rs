use super::*;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicUsize, Ordering};

const FONT: &[u8] =
    include_bytes!("../../../../../../packages/studio/test/fixtures/fonts/InterVariable-Latin.ttf");

struct Temporary(std::path::PathBuf);
impl Temporary {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("exec-font-attribution-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        Self(root.canonicalize().unwrap())
    }
}
impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn scan_clocks_keep_queue_and_scanner_intervals_disjoint() {
    let queued = Instant::now();
    let started = queued + Duration::from_millis(11);
    let ended = started + Duration::from_millis(17);
    let scan = FontScan::from_times(
        queued,
        started,
        ended,
        Some(5_000_000),
        serde_json::json!({}),
    )
    .unwrap();
    assert_eq!(
        (scan.queue_ms, scan.wall_ms, scan.thread_cpu_ms),
        (11.0, 17.0, Some(5.0))
    );
    assert!(FontScan::from_times(started, queued, ended, None, serde_json::json!({})).is_none());
    assert!(FontScan::from_times(queued, ended, started, None, serde_json::json!({})).is_none());
}

#[tokio::test]
async fn observed_result_reuses_exact_scan_owner_without_scanning_again() {
    let temporary = Temporary::new();
    let source = temporary.0.join("font.ttf");
    std::fs::write(&source, FONT).unwrap();
    let cache = temporary.0.join("cache");
    let paths = BTreeSet::from([source]);
    let calls = AtomicUsize::new(0);
    let result = scan_observed(Instant::now(), || {
        calls.fetch_add(1, Ordering::Relaxed);
        scan::scan_paths(&cache, paths.clone())
    })
    .unwrap();
    let diagnostic = result.scan.as_ref().unwrap();
    assert_eq!(diagnostic.phases["counts"]["createdFaces"], 1);
    let expected = scan::scan_paths(&cache, paths).unwrap();
    assert_eq!(expected.files[0].file, result.fonts.files[0].file);
    let bytes = std::fs::read(cache.join(&expected.files[0].file)).unwrap();
    assert_eq!(bytes, super::super::sfnt::extract_face(FONT, 0).unwrap());
    assert_eq!(expected.files.len(), result.fonts.files.len());
    let catalog = FontCatalog::new(cache);
    let fonts = result.fonts.clone();
    assert!(catalog
        .scan_job
        .set(Arc::new(ScanJob {
            result: Mutex::new(Some(Ok(result))),
            finished: Notify::new(),
        }))
        .is_ok());
    let mut observation = FontObservation::observed();
    let returned = catalog
        .get(
            Deadline::command(),
            Arc::new(tokio::sync::Semaphore::new(0)),
            &mut observation,
        )
        .await
        .unwrap();
    assert!(Arc::ptr_eq(&fonts, &returned));
    assert_eq!(calls.load(Ordering::Relaxed), 1);
    let report = observation.scan_json().unwrap();
    assert_eq!(report["jobReuse"], true);
    assert_eq!(report.as_object().unwrap().len(), 5);
    observation.reused();
    assert!(observation.scan_json().is_none());
}

#[tokio::test]
async fn inert_created_scan_has_no_invented_diagnostics() {
    let temporary = Temporary::new();
    let fonts = Arc::new(ScannedFonts {
        directory: temporary.0.clone(),
        files: Vec::new(),
        families: serde_json::json!([]),
    });
    let catalog = FontCatalog::new(temporary.0.clone());
    assert!(catalog
        .scan_job
        .set(Arc::new(ScanJob {
            result: Mutex::new(Some(Ok(ScanResult::unobserved(fonts.clone())))),
            finished: Notify::new(),
        }))
        .is_ok());
    let mut observation = FontObservation::observed();
    let returned = catalog
        .get(
            Deadline::command(),
            Arc::new(tokio::sync::Semaphore::new(0)),
            &mut observation,
        )
        .await
        .unwrap();
    assert!(Arc::ptr_eq(&fonts, &returned));
    assert!(observation.scan_json().is_none());
    assert!(!FontObservation::inert().scan_enabled());
}

#[tokio::test]
async fn warm_without_a_free_permit_starts_no_scan_and_never_replaces_an_owner() {
    let temporary = Temporary::new();
    let catalog = FontCatalog::new(temporary.0.join("fonts"));
    catalog.warm(Arc::new(tokio::sync::Semaphore::new(0)));
    tokio::task::yield_now().await;
    assert!(catalog.scan_job.get().is_none());
    let fonts = Arc::new(ScannedFonts {
        directory: temporary.0.clone(),
        files: Vec::new(),
        families: serde_json::json!([]),
    });
    let owner = Arc::new(ScanJob {
        result: Mutex::new(Some(Ok(ScanResult::unobserved(fonts.clone())))),
        finished: Notify::new(),
    });
    assert!(catalog.scan_job.set(owner.clone()).is_ok());
    catalog.warm(Arc::new(tokio::sync::Semaphore::new(1)));
    tokio::task::yield_now().await;
    assert!(Arc::ptr_eq(&catalog.scan_job.get().unwrap(), &owner));
}

#[tokio::test]
async fn cold_boot_catalog_remains_uninitialized_until_first_studio_demand() {
    let temporary = Temporary::new();
    let cache = temporary.0.join("fonts");
    let catalog = FontCatalog::new(cache.clone());
    tokio::task::yield_now().await;
    assert!(!catalog.is_initialized());
    assert!(!cache.exists());
}

#[tokio::test]
async fn saturated_io_waits_for_permit_and_joins_single_flight_scan_across_ui_and_host() {
    let temporary = Temporary::new();
    let catalog = FontCatalog::new(temporary.0.join("fonts"));
    let io = Arc::new(tokio::sync::Semaphore::new(1));
    let held = io.clone().acquire_owned().await.unwrap();
    let (ui_cat, ui_io) = (catalog.clone(), io.clone());
    let ui = tokio::spawn(async move { ui_cat.list(Deadline::command(), ui_io).await });
    let (host_cat, host_io) = (catalog.clone(), io.clone());
    let host = tokio::spawn(async move {
        host_cat
            .get(
                Deadline::command(),
                host_io,
                &mut FontObservation::observed(),
            )
            .await
    });
    tokio::time::sleep(Duration::from_millis(25)).await;
    assert!(!catalog.is_initialized() && !ui.is_finished() && !host.is_finished());
    drop(held);
    let ui_list = ui.await.unwrap().unwrap();
    let host_fonts = host.await.unwrap().unwrap();
    assert!(catalog.is_initialized());
    assert_eq!(ui_list["families"], host_fonts.families);
}

#[tokio::test]
async fn saturated_io_permit_waits_in_bytes_and_enforces_deadline_timeout() {
    let temporary = Temporary::new();
    let timeout_catalog = FontCatalog::new(temporary.0.join("timeout-fonts"));
    let empty_io = Arc::new(tokio::sync::Semaphore::new(0));
    let short = Deadline(Instant::now() + Duration::from_millis(35));
    assert_eq!(
        timeout_catalog
            .list(short, empty_io.clone())
            .await
            .unwrap_err()
            .code,
        "timeout"
    );
    assert!(!timeout_catalog.is_initialized());
    let source = temporary.0.join("inter.ttf");
    std::fs::write(&source, FONT).unwrap();
    let cache = temporary.0.join("seeded-cache");
    let scanned = Arc::new(scan::scan_paths(&cache, BTreeSet::from([source])).unwrap());
    let font_id = scanned.files[0].id.clone();
    let catalog = FontCatalog::new(cache);
    assert!(catalog
        .scan_job
        .set(Arc::new(ScanJob {
            result: Mutex::new(Some(Ok(ScanResult::unobserved(scanned)))),
            finished: Notify::new(),
        }))
        .is_ok());
    let short = Deadline(Instant::now() + Duration::from_millis(35));
    assert_eq!(
        catalog
            .bytes(&font_id, short, empty_io)
            .await
            .unwrap_err()
            .code,
        "timeout"
    );
    let io = Arc::new(tokio::sync::Semaphore::new(1));
    let held = io.clone().acquire_owned().await.unwrap();
    let releaser = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(20)).await;
        drop(held);
    });
    let payload = catalog
        .bytes(&font_id, Deadline::command(), io)
        .await
        .unwrap();
    releaser.await.unwrap();
    assert!(payload["bytes"].as_str().is_some_and(|b| !b.is_empty()));
}

#[tokio::test]
async fn transient_scan_failure_does_not_poison_catalog_and_succeeds_on_retry() {
    let temporary = Temporary::new();
    let cache = temporary.0.join("fonts-cache");
    std::fs::write(&cache, b"blocking-file").unwrap();
    let catalog = FontCatalog::new(cache.clone());
    let io = Arc::new(tokio::sync::Semaphore::new(1));
    assert!(catalog.list(Deadline::command(), io.clone()).await.is_err());
    assert!(!catalog.is_initialized());
    std::fs::remove_file(&cache).unwrap();
    let recovered = catalog.list(Deadline::command(), io).await.unwrap();
    assert!(catalog.is_initialized());
    assert!(recovered["families"].is_array());
}
