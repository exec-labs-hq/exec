use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use exec_domain::store::orchestration::{FileChannelWorker, WorkerStatusMirror};
use sha2::{Digest, Sha256};

use super::envelope::StatusFile;
use super::io::read_regular_file;
use crate::services::Services;

type StatusKey = (String, String, i64);

pub(super) fn mirror_status(services: &Services, worker: &FileChannelWorker, directory: &Path) {
    let path = directory.join("status.json");
    let Ok(bytes) = read_regular_file(&path, 16 * 1024) else {
        return;
    };
    let mut hash = [0_u8; 32];
    hash.copy_from_slice(&Sha256::digest(&bytes));
    let key = (
        worker.run_id.clone(),
        worker.worker_id.clone(),
        worker.generation,
    );
    let mut cache = status_cache().lock().ok();
    if cache
        .as_ref()
        .is_some_and(|cache| cache.get(&key) == Some(&hash))
    {
        return;
    }
    let Some(status) = StatusFile::parse(&bytes) else {
        return;
    };
    if status.worker_id != worker.worker_id || status.generation != worker.generation {
        return;
    }
    if services
        .store
        .mirror_file_worker_status(
            &worker.run_id,
            &worker.worker_id,
            worker.generation,
            WorkerStatusMirror {
                state: status.liveness(),
                headline: &status.headline,
                observed_at_ms: services.now_ms(),
            },
        )
        .is_ok()
    {
        if let Some(cache) = cache.as_mut() {
            cache.insert(key, hash);
        }
    }
}

pub(super) fn reconcile_status_cache(workers: &[FileChannelWorker]) {
    let Ok(mut cache) = status_cache().lock() else {
        return;
    };
    let live = workers
        .iter()
        .map(|worker| {
            (
                worker.run_id.clone(),
                worker.worker_id.clone(),
                worker.generation,
            )
        })
        .collect::<HashSet<_>>();
    cache.retain(|key, _| live.contains(key));
}

fn status_cache() -> &'static Mutex<HashMap<StatusKey, [u8; 32]>> {
    static CACHE: OnceLock<Mutex<HashMap<StatusKey, [u8; 32]>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}
