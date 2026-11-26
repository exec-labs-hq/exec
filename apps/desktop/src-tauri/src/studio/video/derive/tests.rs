//! Fail-before-fix tests for derive priority queue, dedupe, pause/resume, `.failed`, and laziness.
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;

use super::*;
use crate::studio::manifest::MediaKind;
use crate::studio::video::job::cancel::CancelToken;

const HASH: &str = "0123456789abcdef0123456789abcdef01234567";

struct TempDerived {
    root: PathBuf,
}

impl TempDerived {
    fn new() -> Self {
        let raw = std::env::temp_dir().join(format!("exec-derive-q-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&raw).unwrap();
        let root = raw.canonicalize().unwrap();
        Self { root }
    }

    fn job(&self, recipe: DeriveRecipe) -> DeriveJob {
        DeriveJob {
            project_id: "cp_11111111-2222-3333-4444-555555555555".into(),
            derived_root: self.root.clone(),
            source_path: self.root.join("source.mp4"),
            hash: HASH.into(),
            recipe,
            cap_bytes: DEFAULT_CACHE_CAP_BYTES,
            referenced_hashes: HashSet::new(),
            live_hashes: None,
        }
    }
}

impl Drop for TempDerived {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

struct RecordingRunner {
    calls: Arc<Mutex<Vec<DeriveRecipe>>>,
    fail_recipe: Option<DeriveRecipe>,
    gate: Option<Arc<Notify>>,
    started_first: Arc<AtomicBool>,
    first_notify: Arc<Notify>,
}

impl RecordingRunner {
    fn ok() -> (Arc<Self>, Arc<Mutex<Vec<DeriveRecipe>>>) {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let runner = Arc::new(Self {
            calls: calls.clone(),
            fail_recipe: None,
            gate: None,
            started_first: Arc::new(AtomicBool::new(false)),
            first_notify: Arc::new(Notify::new()),
        });
        (runner, calls)
    }
}

impl DeriveRunner for RecordingRunner {
    fn run(&self, job: &DeriveJob, _cancel: CancelToken) -> queue::DeriveFuture {
        let recipe = job.recipe;
        let root = job.derived_root.clone();
        let hash = job.hash.clone();
        let calls = self.calls.clone();
        let fail = self.fail_recipe == Some(recipe);
        let gate = self.gate.clone();
        let started_first = self.started_first.clone();
        let first_notify = self.first_notify.clone();
        Box::pin(async move {
            calls.lock().unwrap().push(recipe);
            if !started_first.swap(true, Ordering::AcqRel) {
                first_notify.notify_waiters();
                if let Some(gate) = gate {
                    gate.notified().await;
                }
            }
            if fail {
                return Err(DeriveRunError {
                    stderr_tail: "decoder error: unsupported codec\n".into(),
                });
            }
            let out = recipe_output_path(&root, &hash, recipe);
            write_atomic_file(&out, b"derived-primary").map_err(|e| DeriveRunError {
                stderr_tail: e.to_string(),
            })?;
            for sibling in recipe_sibling_paths(&root, &hash, recipe) {
                write_atomic_file(&sibling, b"derived-sibling").map_err(|e| DeriveRunError {
                    stderr_tail: e.to_string(),
                })?;
            }
            Ok(())
        })
    }
}

#[test]
fn idle_lazy_worker_has_zero_workers_and_status_read_does_not_initialize() {
    let tmp = TempDerived::new();
    let (runner, _) = RecordingRunner::ok();
    let lazy = LazyDeriveWorker::new(runner, Arc::new(|_| {}));

    assert!(!lazy.is_initialized());
    assert_eq!(lazy.worker_count(), 0);

    let status = lazy.status_for("cp_a", &tmp.root, HASH);
    assert_eq!(status.poster, DeriveState::Missing);
    assert_eq!(status.proxy, DeriveState::Missing);
    assert!(
        !lazy.is_initialized(),
        "status read must never spawn worker"
    );
    assert_eq!(lazy.worker_count(), 0);
}

#[test]
fn needs_proxy_and_allowed_derived_mime_enforce_contract_rules() {
    let base = ProbeFacts {
        kind: MediaKind::Video,
        duration_ms: 5000,
        width: 1920,
        height: 1080,
        fps: Some(30.0),
        has_audio: true,
        vcodec: Some("avc1".into()),
        acodec: Some("aac ".into()),
        rotation: 0,
        bitrate_kbps: Some(8_000),
        vfr: false,
        bytes: 5_000_000,
    };
    assert!(!needs_proxy(&base));
    assert!(needs_proxy(&ProbeFacts {
        width: 3840,
        height: 2160,
        ..base.clone()
    }));
    assert!(needs_proxy(&ProbeFacts {
        vcodec: Some("hvc1".into()),
        ..base.clone()
    }));
    assert!(needs_proxy(&ProbeFacts {
        bitrate_kbps: Some(40_001),
        ..base.clone()
    }));
    assert!(needs_proxy(&ProbeFacts {
        vfr: true,
        ..base.clone()
    }));

    assert_eq!(allowed_derived_mime("poster-v1.jpg"), Some("image/jpeg"));
    assert_eq!(allowed_derived_mime("sprite-v1.jpg"), Some("image/jpeg"));
    assert_eq!(
        allowed_derived_mime("sprite-v1.json"),
        Some("application/json")
    );
    assert_eq!(
        allowed_derived_mime("peaks-v1.bin"),
        Some("application/octet-stream")
    );
    assert_eq!(allowed_derived_mime("peaks-v1.png"), Some("image/png"));
    assert_eq!(allowed_derived_mime("proxy-v1.mp4"), Some("video/mp4"));
    for forbidden in [
        "poster-v1.jpg.part",
        "poster-v1.failed",
        "proxy-v1.mp4.part",
        "../poster-v1.jpg",
        "unknown.jpg",
    ] {
        assert_eq!(allowed_derived_mime(forbidden), None, "{forbidden}");
    }
}

#[tokio::test]
async fn priority_order_dedupe_and_pause_resume_work_as_contracted() {
    let tmp = TempDerived::new();
    let (runner, calls) = RecordingRunner::ok();
    let events = Arc::new(Mutex::new(Vec::<DeriveEvent>::new()));
    let sink_events = events.clone();
    let worker = DeriveWorker::spawn(
        runner,
        Arc::new(move |ev| sink_events.lock().unwrap().push(ev)),
    );

    worker.pause();
    assert!(worker.is_paused());
    assert!(worker.enqueue(tmp.job(DeriveRecipe::ProxyV1)));
    assert!(worker.enqueue(tmp.job(DeriveRecipe::SpriteV1)));
    assert!(worker.enqueue(tmp.job(DeriveRecipe::PeaksV1)));
    assert!(worker.enqueue(tmp.job(DeriveRecipe::PosterV1)));
    // Duplicate enqueue must be deduped.
    assert!(!worker.enqueue(tmp.job(DeriveRecipe::PosterV1)));

    tokio::time::sleep(Duration::from_millis(40)).await;
    assert!(
        calls.lock().unwrap().is_empty(),
        "paused worker must not start queued jobs"
    );

    worker.resume();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    loop {
        if calls.lock().unwrap().len() == 4 {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "derive timed out");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    assert_eq!(
        *calls.lock().unwrap(),
        vec![
            DeriveRecipe::PosterV1,
            DeriveRecipe::PeaksV1,
            DeriveRecipe::SpriteV1,
            DeriveRecipe::ProxyV1,
        ]
    );
    let st = worker.status_for("cp_11111111-2222-3333-4444-555555555555", &tmp.root, HASH);
    assert_eq!(st.poster, DeriveState::Ready);
    assert_eq!(st.peaks, DeriveState::Ready);
    assert_eq!(st.sprite, DeriveState::Ready);
    assert_eq!(st.proxy, DeriveState::Ready);
    worker.shutdown();
}

#[tokio::test]
async fn failed_marker_stores_stderr_tail_and_prevents_retry_loops() {
    let tmp = TempDerived::new();
    let run_count = Arc::new(AtomicUsize::new(0));
    let calls = Arc::new(Mutex::new(Vec::new()));
    let runner = Arc::new(RecordingRunner {
        calls: calls.clone(),
        fail_recipe: Some(DeriveRecipe::PosterV1),
        gate: None,
        started_first: Arc::new(AtomicBool::new(false)),
        first_notify: Arc::new(Notify::new()),
    });
    let worker = DeriveWorker::spawn(
        runner,
        Arc::new({
            let count = run_count.clone();
            move |ev| {
                if ev.state == DeriveState::Failed {
                    count.fetch_add(1, Ordering::AcqRel);
                }
            }
        }),
    );

    assert!(worker.enqueue(tmp.job(DeriveRecipe::PosterV1)));
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while run_count.load(Ordering::Acquire) == 0 {
        assert!(
            tokio::time::Instant::now() < deadline,
            "failure never arrived"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let marker = failed_marker_path(&tmp.root, HASH, DeriveRecipe::PosterV1);
    assert!(marker.exists());
    let contents = fs::read_to_string(&marker).unwrap();
    assert!(contents.contains("decoder error: unsupported codec"));
    assert_eq!(
        recipe_status(&tmp.root, HASH, DeriveRecipe::PosterV1),
        DeriveState::Failed
    );
    // Re-enqueuing a failed recipe must be refused so failures never retry-loop.
    assert!(!worker.enqueue(tmp.job(DeriveRecipe::PosterV1)));
    assert_eq!(calls.lock().unwrap().len(), 1);
    worker.shutdown();
}
