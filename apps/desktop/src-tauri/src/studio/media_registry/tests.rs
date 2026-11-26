//! Owning regressions drafted during source freeze; not executed yet.
use super::*;

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

use crate::studio::{authority::Grant, state::Project};

const BYTES: &[u8] = b"registered immutable image fixture";

struct Fixture {
    root: PathBuf,
    project: Arc<Project>,
    hash: String,
    file: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("exec-studio-media-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let hash = ring::digest::digest(&SHA1_FOR_LEGACY_USE_ONLY, BYTES)
            .as_ref()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let parent = root.join("media").join(&hash[..2]);
        std::fs::create_dir_all(&parent).unwrap();
        let file = parent.join(format!("{hash}.png"));
        std::fs::write(&file, BYTES).unwrap();
        let entry = manifest::Media::image(
            hash.clone(),
            "png".to_owned(),
            "image/png".to_owned(),
            BYTES.len() as u64,
            1,
            1,
            "imported".to_owned(),
        );
        let project = Project {
            id: "cp_a".to_owned(),
            slug: "fixture".to_owned(),
            root: crate::studio::files::Root::Saved,
            directory: root.clone(),
            wiring_dir: root.clone(),
            blob_dir: root.clone(),
            grant: Grant {
                read_only: false,
                thread_id: "thread".to_owned(),
                actor: "person:test".to_owned(),
                local_epoch: 1,
                account_epoch: 1,
                worktree: root.clone(),
                roots: vec![root.to_string_lossy().into_owned()],
            },
            generation: AtomicU64::new(1),
            clients: Mutex::new(HashMap::new()),
            saved_hashes: Mutex::new(HashMap::new()),
            media: Mutex::new(HashMap::from([(hash.clone(), entry)])),
            active_generations: AtomicUsize::new(0),
            timeline_write: Arc::new(tokio::sync::Semaphore::new(1)),
            runs: Mutex::new(HashMap::new()),
            touched: Mutex::new(Instant::now()),
            watcher: Mutex::new(None),
        };
        Self {
            root,
            project: Arc::new(project),
            hash,
            file,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn same_byte_atomic_replacement_is_readmitted_without_an_eviction_workaround() {
    let fixture = Fixture::new();
    let registry = MediaRegistry::new();
    let first = registry
        .resolve(&fixture.project, &fixture.hash, "png")
        .unwrap();
    assert_eq!(first.read(0, BYTES.len()).unwrap(), BYTES);
    let staged = fixture.file.with_extension("replacement");
    std::fs::write(&staged, BYTES).unwrap();
    std::fs::rename(staged, &fixture.file).unwrap();
    assert_eq!(
        registry
            .resolve(&fixture.project, &fixture.hash, "png")
            .unwrap()
            .read(0, BYTES.len())
            .unwrap(),
        BYTES
    );
}

#[test]
fn cache_hit_cannot_authorize_a_different_project_directory() {
    let first = Fixture::new();
    let second = Fixture::new();
    let registry = MediaRegistry::new();
    assert!(registry.resolve(&first.project, &first.hash, "png").is_ok());
    // The second directory's indexed path is corrupt, while the first descriptor is valid.
    let corrupt = vec![b'x'; BYTES.len()];
    std::fs::write(&second.file, corrupt).unwrap();
    assert!(registry
        .resolve(&second.project, &second.hash, "png")
        .is_err());
}

#[test]
fn cache_hit_rechecks_the_current_registered_byte_length() {
    let fixture = Fixture::new();
    let registry = MediaRegistry::new();
    assert!(registry
        .resolve(&fixture.project, &fixture.hash, "png")
        .is_ok());
    fixture
        .project
        .media
        .lock()
        .unwrap()
        .get_mut(&fixture.hash)
        .unwrap()
        .bytes += 1;
    assert!(registry
        .resolve(&fixture.project, &fixture.hash, "png")
        .is_err());
}

#[test]
fn explicit_clear_prevents_descriptor_reuse_for_a_corrupt_replacement() {
    let fixture = Fixture::new();
    let registry = MediaRegistry::new();
    assert!(registry
        .resolve(&fixture.project, &fixture.hash, "png")
        .is_ok());
    registry.clear();
    let staged = fixture.file.with_extension("replacement");
    std::fs::write(&staged, vec![b'x'; BYTES.len()]).unwrap();
    std::fs::rename(staged, &fixture.file).unwrap();
    assert!(registry
        .resolve(&fixture.project, &fixture.hash, "png")
        .is_err());
}

#[test]
fn clear_during_admission_cannot_repopulate_the_old_cache() {
    let fixture = Fixture::new();
    let registry = MediaRegistry::new();
    assert!(registry
        .resolve_with(&fixture.project, &fixture.hash, "png", || registry.clear())
        .is_err());
    assert!(registry.cached.lock().unwrap().is_empty());
    assert!(registry
        .resolve(&fixture.project, &fixture.hash, "png")
        .is_ok());
}

#[test]
fn retained_descriptor_is_revoked_by_clear_and_host_generation_change() {
    let fixture = Fixture::new();
    let registry = MediaRegistry::new();
    let retained = registry
        .resolve(&fixture.project, &fixture.hash, "png")
        .unwrap();
    registry.clear();
    assert!(retained.read(0, BYTES.len()).is_err());
    let retained = registry
        .resolve(&fixture.project, &fixture.hash, "png")
        .unwrap();
    fixture.project.generation.store(2, Ordering::Release);
    assert!(retained.read(0, BYTES.len()).is_err());
}
