//! Fail-before-fix tests for byte-capped derive cache eviction and overwrite accounting.
use std::collections::HashSet;
use std::fs;
use std::thread;
use std::time::Duration;

use super::evict::{
    cache_cap_from_mb, evict_to_cap, DeriveCacheLedger, DEFAULT_CACHE_CAP_BYTES,
    DEFAULT_CACHE_CAP_MB,
};

const HASH_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HASH_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const HASH_C: &str = "cccccccccccccccccccccccccccccccccccccccc";

#[test]
fn cache_cap_setting_defaults_to_2_gib_and_clamps() {
    assert_eq!(cache_cap_from_mb(None), DEFAULT_CACHE_CAP_BYTES);
    assert_eq!(
        cache_cap_from_mb(Some(DEFAULT_CACHE_CAP_MB)),
        DEFAULT_CACHE_CAP_BYTES
    );
    assert_eq!(cache_cap_from_mb(Some(1024)), 1024 * 1024 * 1024);
    assert_eq!(cache_cap_from_mb(Some(1)), 64 * 1024 * 1024);
    assert_eq!(cache_cap_from_mb(Some(999_999)), 65_536 * 1024 * 1024);
}

#[test]
fn cache_stays_under_cap_after_1000_inserts_with_overwrites_and_spares_referenced() {
    let cap = 20_000_u64;
    let mut ledger = DeriveCacheLedger::new(cap);
    let referenced = HashSet::from([HASH_A.to_owned()]);

    // Insert referenced asset first so it is the oldest entry.
    ledger.record(
        format!("{HASH_A}/proxy-v1.mp4"),
        HASH_A.to_owned(),
        5_000,
        &referenced,
    );

    for i in 0_u64..1_000 {
        let slot = i % 250;
        let hash = format!("{slot:040x}");
        let key = format!("{hash}/sprite-v1.jpg");
        let bytes = 300 + (i % 7) * 100;
        ledger.record(key, hash, bytes, &referenced);
        assert!(
            ledger.total_bytes() <= cap,
            "byte cap exceeded at insert {i}: {} > {cap}",
            ledger.total_bytes()
        );
        assert!(
            ledger.contains(&format!("{HASH_A}/proxy-v1.mp4")),
            "referenced hash was evicted at insert {i}"
        );
    }
    assert!(ledger.len() > 1);
    assert!(ledger.total_bytes() <= cap);
}

#[test]
fn overwrite_subtracts_previous_bytes_before_accounting() {
    let mut ledger = DeriveCacheLedger::new(1_000);
    let empty = HashSet::new();
    ledger.record("k1".into(), HASH_B.into(), 800, &empty);
    assert_eq!(ledger.total_bytes(), 800);
    // Overwrite same key with smaller payload; must not double-count.
    ledger.record("k1".into(), HASH_B.into(), 200, &empty);
    assert_eq!(ledger.total_bytes(), 200);
    ledger.record("k2".into(), HASH_C.into(), 800, &empty);
    assert_eq!(ledger.total_bytes(), 1_000);
    assert!(ledger.contains("k1"));
    assert!(ledger.contains("k2"));
}

#[test]
fn disk_evict_to_cap_deletes_oldest_unreferenced_and_spares_referenced() {
    let raw_root = std::env::temp_dir().join(format!("exec-derive-evict-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&raw_root).unwrap();
    let root = raw_root.canonicalize().unwrap();
    let dir_a = root.join(HASH_A);
    let dir_b = root.join(HASH_B);
    let dir_c = root.join(HASH_C);
    fs::create_dir_all(&dir_a).unwrap();
    fs::create_dir_all(&dir_b).unwrap();
    fs::create_dir_all(&dir_c).unwrap();

    // Oldest is HASH_A (referenced), next oldest is HASH_B (unreferenced), newest is HASH_C.
    let file_a = dir_a.join("proxy-v1.mp4");
    fs::write(&file_a, vec![1u8; 500]).unwrap();
    thread::sleep(Duration::from_millis(20));
    let file_b = dir_b.join("proxy-v1.mp4");
    fs::write(&file_b, vec![2u8; 600]).unwrap();
    thread::sleep(Duration::from_millis(20));
    let file_c = dir_c.join("proxy-v1.mp4");
    fs::write(&file_c, vec![3u8; 500]).unwrap();

    let referenced = HashSet::from([HASH_A.to_owned()]);
    let report = evict_to_cap(&root, 1_100, &referenced).unwrap();
    assert!(file_a.exists(), "referenced hash must never be evicted");
    assert!(!file_b.exists(), "oldest unreferenced hash must be evicted");
    assert!(file_c.exists(), "newest unreferenced hash stays within cap");
    assert_eq!(report.removed_files, 1);
    assert_eq!(report.removed_bytes, 600);
    assert_eq!(report.remaining_bytes, 1_000);

    let _ = fs::remove_dir_all(&root);
}

struct PostShutdownRunner {
    ran: std::sync::Arc<std::sync::Mutex<Vec<super::DeriveRecipe>>>,
}

impl super::DeriveRunner for PostShutdownRunner {
    fn run(
        &self,
        job: &super::DeriveJob,
        _cancel: crate::studio::video::job::cancel::CancelToken,
    ) -> super::queue::DeriveFuture {
        let recipe = job.recipe;
        let root = job.derived_root.clone();
        let hash = job.hash.clone();
        let ran = self.ran.clone();
        Box::pin(async move {
            ran.lock().unwrap().push(recipe);
            let out = super::recipe_output_path(&root, &hash, recipe);
            super::write_atomic_file(&out, b"ok").map_err(|e| super::DeriveRunError {
                stderr_tail: e.to_string(),
            })?;
            Ok(())
        })
    }
}

#[tokio::test]
async fn lazy_worker_recovers_after_shutdown_and_preserves_pre_paused() {
    use super::{recipe_status, DeriveJob, DeriveRecipe, DeriveState, LazyDeriveWorker};
    let raw_root = std::env::temp_dir().join(format!("exec-lazy-derive-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&raw_root).unwrap();
    let root = raw_root.canonicalize().unwrap();
    let ran = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let runner = std::sync::Arc::new(PostShutdownRunner { ran: ran.clone() });
    let lazy = LazyDeriveWorker::new(runner, std::sync::Arc::new(|_| {}));

    let make_job = |recipe| DeriveJob {
        project_id: "cp_11111111-2222-3333-4444-555555555555".into(),
        derived_root: root.clone(),
        source_path: root.join("source.mp4"),
        hash: HASH_A.into(),
        recipe,
        cap_bytes: DEFAULT_CACHE_CAP_BYTES,
        referenced_hashes: Default::default(),
        live_hashes: None,
    };

    assert!(lazy.enqueue(make_job(DeriveRecipe::PosterV1)));
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while recipe_status(&root, HASH_A, DeriveRecipe::PosterV1) != DeriveState::Ready {
        assert!(tokio::time::Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    lazy.shutdown();
    assert!(
        !lazy.is_initialized(),
        "shutdown must drop dead worker and return to idle"
    );

    lazy.pause();
    assert!(
        lazy.enqueue(make_job(DeriveRecipe::ProxyV1)),
        "enqueue after shutdown must succeed on a fresh worker"
    );
    assert_eq!(lazy.worker_count(), 2);
    tokio::time::sleep(Duration::from_millis(30)).await;
    assert_eq!(*ran.lock().unwrap(), vec![DeriveRecipe::PosterV1]);

    lazy.resume();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while recipe_status(&root, HASH_A, DeriveRecipe::ProxyV1) != DeriveState::Ready {
        assert!(tokio::time::Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(
        *ran.lock().unwrap(),
        vec![DeriveRecipe::PosterV1, DeriveRecipe::ProxyV1]
    );
    lazy.shutdown();
    let _ = fs::remove_dir_all(&root);
}
