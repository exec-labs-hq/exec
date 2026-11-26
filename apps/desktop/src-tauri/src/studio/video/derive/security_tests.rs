//! Security and lifecycle tests for F1 derive storage, eviction, live hashes, and project cancellation.
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;

use super::{
    derived_root, evict_to_cap, recipe_output_path, recipe_status, write_atomic_file,
    write_failed_marker, DeriveJob, DeriveRecipe, DeriveRunError, DeriveRunner, DeriveState,
    LazyDeriveWorker,
};
use crate::studio::video::job::cancel::CancelToken;

const HASH_1: &str = "1111111111111111111111111111111111111111";
const HASH_2: &str = "2222222222222222222222222222222222222222";

struct CanonTemp(PathBuf);

impl CanonTemp {
    fn new(tag: &str) -> Self {
        let raw =
            std::env::temp_dir().join(format!("exec-derive-sec-{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&raw).unwrap();
        Self(raw.canonicalize().unwrap())
    }
}

impl Drop for CanonTemp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(unix)]
#[test]
fn rejects_symlinked_derived_root_and_hash_dirs_and_never_resurrects_discarded_draft() {
    use std::os::unix::fs::symlink;

    let tmp = CanonTemp::new("symlink");
    let outside = tmp.0.join("outside");
    let outside_hash = outside.join(HASH_1);
    fs::create_dir_all(&outside_hash).unwrap();
    fs::write(outside_hash.join("poster-v1.jpg"), b"outside-poster").unwrap();

    // Symlinked `derived` root must be rejected in reads, writes, failed markers, and eviction.
    let proj_sym_root = tmp.0.join("proj-sym-root");
    fs::create_dir_all(proj_sym_root.join("media")).unwrap();
    symlink(&outside, proj_sym_root.join("media/derived")).unwrap();
    let sym_derived = derived_root(&proj_sym_root);

    assert_eq!(
        recipe_status(&sym_derived, HASH_1, DeriveRecipe::PosterV1),
        DeriveState::Missing
    );
    assert!(write_atomic_file(
        &recipe_output_path(&sym_derived, HASH_1, DeriveRecipe::PosterV1),
        b"x"
    )
    .is_err());
    assert!(write_failed_marker(&sym_derived, HASH_1, DeriveRecipe::PosterV1, "err").is_err());
    assert!(evict_to_cap(&sym_derived, 0, &HashSet::new()).is_err());
    assert!(outside_hash.join("poster-v1.jpg").exists());

    // Symlinked `<sha1>` subdir inside real `derived` root must also be rejected.
    let proj_sym_hash = tmp.0.join("proj-sym-hash");
    let real_derived = derived_root(&proj_sym_hash);
    fs::create_dir_all(&real_derived).unwrap();
    symlink(&outside_hash, real_derived.join(HASH_1)).unwrap();

    assert_eq!(
        recipe_status(&real_derived, HASH_1, DeriveRecipe::PosterV1),
        DeriveState::Missing
    );
    assert!(write_atomic_file(
        &recipe_output_path(&real_derived, HASH_1, DeriveRecipe::PosterV1),
        b"x"
    )
    .is_err());
    assert!(write_failed_marker(&real_derived, HASH_1, DeriveRecipe::PosterV1, "err").is_err());
    let report = evict_to_cap(&real_derived, 0, &HashSet::new()).unwrap();
    assert_eq!(report.removed_files, 0);
    assert!(outside_hash.join("poster-v1.jpg").exists());

    // Discarded draft (missing project/media dir) must NEVER be resurrected by write_failed_marker.
    let discarded_draft = tmp.0.join("discarded-draft");
    let discarded_derived = derived_root(&discarded_draft);
    assert!(write_failed_marker(
        &discarded_derived,
        HASH_1,
        DeriveRecipe::PosterV1,
        "late fail"
    )
    .is_err());
    assert!(!discarded_draft.exists());
}

#[test]
fn evict_to_cap_skips_non_sha1_dirs_and_unknown_files_preserving_non_empty_dir() {
    let tmp = CanonTemp::new("evict-allowlist");
    let root = tmp.0.join("derived");
    let bad_dir = root.join("not-a-sha1-dir");
    let hash_dir = root.join(HASH_1);
    fs::create_dir_all(&bad_dir).unwrap();
    fs::create_dir_all(&hash_dir).unwrap();

    let non_sha_file = bad_dir.join("poster-v1.jpg");
    let unknown_file = hash_dir.join("keep-custom.txt");
    let known_recipe = hash_dir.join("poster-v1.jpg");
    let known_failed = hash_dir.join("proxy-v1.failed");
    fs::write(&non_sha_file, vec![1u8; 500]).unwrap();
    fs::write(&unknown_file, vec![2u8; 500]).unwrap();
    fs::write(&known_recipe, vec![3u8; 500]).unwrap();
    fs::write(&known_failed, vec![4u8; 200]).unwrap();

    let report = evict_to_cap(&root, 100, &HashSet::new()).unwrap();
    assert_eq!(report.removed_files, 2);
    assert!(!known_recipe.exists());
    assert!(!known_failed.exists());
    assert!(non_sha_file.exists(), "non-sha1 subdir must not be touched");
    assert!(
        unknown_file.exists(),
        "unknown filename must never be deleted"
    );
    assert!(hash_dir.exists(), "non-empty dir with unknown file stays");
}

struct GateRunner {
    started: Arc<Notify>,
    release: Arc<Notify>,
}

impl DeriveRunner for GateRunner {
    fn run(&self, job: &DeriveJob, cancel: CancelToken) -> super::queue::DeriveFuture {
        let started = self.started.clone();
        let release = self.release.clone();
        let out = recipe_output_path(&job.derived_root, &job.hash, job.recipe);
        Box::pin(async move {
            started.notify_waiters();
            tokio::select! {
                () = cancel.cancelled() => Err(DeriveRunError { stderr_tail: "cancelled".into() }),
                () = release.notified() => {
                    write_atomic_file(&out, &vec![7u8; 600]).map_err(|e| DeriveRunError { stderr_tail: e.to_string() })
                }
            }
        })
    }
}

#[tokio::test]
async fn live_hashes_protect_newly_added_media_and_cancel_project_aborts_without_failed_marker() {
    let tmp = CanonTemp::new("live-cancel");
    let root = tmp.0.join("derived");
    let old_dir = root.join(HASH_2);
    fs::create_dir_all(&old_dir).unwrap();
    let old_file = old_dir.join("poster-v1.jpg");
    fs::write(&old_file, vec![9u8; 600]).unwrap();

    let live_set: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));
    let started = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let worker = LazyDeriveWorker::new(
        Arc::new(GateRunner {
            started: started.clone(),
            release: release.clone(),
        }),
        Arc::new(|_| {}),
    );

    let live_cb = {
        let live_set = live_set.clone();
        Arc::new(move || live_set.lock().unwrap().clone())
    };
    assert!(worker.enqueue(DeriveJob {
        project_id: "cp_live".into(),
        derived_root: root.clone(),
        source_path: tmp.0.join("a.mp4"),
        hash: HASH_1.into(),
        recipe: DeriveRecipe::PosterV1,
        cap_bytes: 700,
        referenced_hashes: Arc::new(HashSet::from([HASH_1.to_owned()])),
        live_hashes: Some(live_cb),
    }));
    started.notified().await;
    assert!(worker.has_active_for_project("cp_live"));
    assert!(!worker.has_active_for_project("cp_other"));

    // Media HASH_2 becomes live AFTER job was enqueued; eviction must spare it!
    live_set.lock().unwrap().insert(HASH_2.to_owned());
    release.notify_waiters();
    for _ in 0..50 {
        if !worker.has_active_for_project("cp_live") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(
        old_file.exists(),
        "live_hashes callback must protect HASH_2"
    );

    // Now enqueue a job for cp_cancel, wait for start, cancel_project -> no .failed marker!
    assert!(worker.enqueue(DeriveJob {
        project_id: "cp_cancel".into(),
        derived_root: root.clone(),
        source_path: tmp.0.join("b.mp4"),
        hash: HASH_2.into(),
        recipe: DeriveRecipe::ProxyV1,
        cap_bytes: 10_000,
        referenced_hashes: Default::default(),
        live_hashes: None,
    }));
    started.notified().await;
    worker.cancel_project("cp_cancel");
    for _ in 0..50 {
        if !worker.has_active_for_project("cp_cancel") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(
        recipe_status(&root, HASH_2, DeriveRecipe::ProxyV1),
        DeriveState::Missing
    );
    worker.shutdown();
}
