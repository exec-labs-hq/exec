//! Lazy on-demand derive worker handle: zero queue, task, or timer exists while idle.
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use super::queue::{DeriveEventSink, DeriveJob, DeriveRunner, DeriveWorker};
use super::store::{status_for_hash, HashDeriveStatus};

pub struct LazyDeriveWorker {
    runner: Arc<dyn DeriveRunner>,
    on_event: DeriveEventSink,
    worker: Mutex<Option<Arc<DeriveWorker>>>,
    spawn_count: Arc<AtomicUsize>,
    pre_paused: AtomicBool,
}

impl LazyDeriveWorker {
    pub fn new(runner: Arc<dyn DeriveRunner>, on_event: DeriveEventSink) -> Self {
        Self {
            runner,
            on_event,
            worker: Mutex::new(None),
            spawn_count: Arc::new(AtomicUsize::new(0)),
            pre_paused: AtomicBool::new(false),
        }
    }

    fn lock_worker(&self) -> MutexGuard<'_, Option<Arc<DeriveWorker>>> {
        self.worker.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn is_initialized(&self) -> bool {
        self.lock_worker().is_some()
    }

    pub fn worker_count(&self) -> usize {
        self.spawn_count.load(Ordering::Acquire)
    }

    pub fn enqueue(&self, job: DeriveJob) -> bool {
        let worker = {
            let mut slot = self.lock_worker();
            match slot.as_ref() {
                Some(existing) => existing.clone(),
                None => {
                    self.spawn_count.fetch_add(1, Ordering::AcqRel);
                    let spawned = DeriveWorker::spawn(self.runner.clone(), self.on_event.clone());
                    if self.pre_paused.load(Ordering::Acquire) {
                        spawned.pause();
                    }
                    *slot = Some(spawned.clone());
                    spawned
                }
            }
        };
        worker.enqueue(job)
    }

    pub fn status_for(
        &self,
        project_id: &str,
        derived_root: &Path,
        hash: &str,
    ) -> HashDeriveStatus {
        let current = self.lock_worker().clone();
        match current {
            Some(worker) => worker.status_for(project_id, derived_root, hash),
            None => status_for_hash(derived_root, hash),
        }
    }

    pub fn pause(&self) {
        self.pre_paused.store(true, Ordering::Release);
        let current = self.lock_worker().clone();
        if let Some(worker) = current {
            worker.pause();
        }
    }

    pub fn resume(&self) {
        self.pre_paused.store(false, Ordering::Release);
        let current = self.lock_worker().clone();
        if let Some(worker) = current {
            worker.resume();
        }
    }

    pub fn has_active_for_project(&self, project_id: &str) -> bool {
        let current = self.lock_worker().clone();
        current.is_some_and(|worker| worker.has_active_for_project(project_id))
    }

    pub fn cancel_project(&self, project_id: &str) {
        let current = self.lock_worker().clone();
        if let Some(worker) = current {
            worker.cancel_project(project_id);
        }
    }

    pub fn shutdown(&self) {
        let taken = self.lock_worker().take();
        if let Some(worker) = taken {
            worker.shutdown();
        }
    }
}
