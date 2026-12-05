//! Shared native test owner; tests exercise real directories and captured children.
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use super::{authority::Grant, state::Project};

pub(crate) fn project(directory: PathBuf, generation: u64) -> Arc<Project> {
    Arc::new(Project {
        id: "cp_test".into(),
        slug: "canvas".into(),
        root: super::files::Root::Saved,
        wiring_dir: directory.clone(),
        blob_dir: directory.clone(),
        grant: Grant {
            read_only: false,
            thread_id: "thread-test".into(),
            actor: "person:test".into(),
            local_epoch: 1,
            account_epoch: 1,
            worktree: directory.clone(),
            roots: vec![directory.to_string_lossy().into_owned()],
        },
        directory,
        generation: AtomicU64::new(generation),
        clients: Mutex::new(HashMap::new()),
        saved_hashes: Mutex::new(HashMap::new()),
        media: Mutex::new(HashMap::new()),
        active_generations: AtomicUsize::new(0),
        timeline_write: Arc::new(tokio::sync::Semaphore::new(1)),
        runs: Mutex::new(HashMap::new()),
        touched: Mutex::new(Instant::now()),
        watcher: Mutex::new(None),
    })
}

/// Real video export and 3D rendering need a GPU-backed macOS session. Hosted CI runs in a virtual
/// machine whose paravirtual GPU cannot render them, so it sets `EXEC_CI_NO_GPU=1`. Developers and
/// `agent-verify` do not set it, so these tests always run where they can.
pub(crate) fn gpu_session() -> bool {
    std::env::var_os("EXEC_CI_NO_GPU").is_none()
}

/// Ends a test early, as passed, when this machine has no GPU session (see `gpu_session`).
macro_rules! skip_without_gpu {
    () => {
        if !$crate::studio::test_project::gpu_session() {
            return;
        }
    };
}
pub(crate) use skip_without_gpu;
