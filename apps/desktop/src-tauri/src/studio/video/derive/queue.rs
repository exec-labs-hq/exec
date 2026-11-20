//! Single-worker priority derive queue with deduplication and pause/resume.
use std::collections::HashSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard};

use serde::Serialize;
use tokio::sync::Notify;

use super::evict::evict_to_cap;
use super::store::{
    recipe_status, status_for_hash, write_failed_marker, DeriveRecipe, DeriveState,
    HashDeriveStatus,
};
use crate::studio::manifest::sha1_hex;
use crate::studio::video::job::cancel::CancelToken;

pub const MAX_QUEUE_ENTRIES: usize = 512;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeriveEvent {
    pub project_id: String,
    pub hash: String,
    pub recipe: DeriveRecipe,
    pub state: DeriveState,
}

#[derive(Clone, Debug)]
pub struct DeriveJob {
    pub project_id: String,
    pub derived_root: PathBuf,
    pub source_path: PathBuf,
    pub hash: String,
    pub recipe: DeriveRecipe,
    pub cap_bytes: u64,
    pub referenced_hashes: HashSet<String>,
}

#[derive(Clone, Debug)]
pub struct DeriveRunError {
    pub stderr_tail: String,
}

pub type DeriveFuture = Pin<Box<dyn Future<Output = Result<(), DeriveRunError>> + Send>>;

pub trait DeriveRunner: Send + Sync {
    fn run(&self, job: &DeriveJob, cancel: CancelToken) -> DeriveFuture;
}

pub type DeriveEventSink = Arc<dyn Fn(DeriveEvent) + Send + Sync>;
type JobKey = (String, String, DeriveRecipe);

struct QueuedItem {
    key: JobKey,
    seq: u64,
    job: DeriveJob,
}

#[derive(Default)]
struct QueueState {
    pending: Vec<QueuedItem>,
    known: HashSet<JobKey>,
    active: Option<JobKey>,
    active_cancel: Option<CancelToken>,
    next_seq: u64,
    paused: bool,
    shutdown: bool,
}

pub struct DeriveWorker {
    state: Mutex<QueueState>,
    notify: Notify,
    runner: Arc<dyn DeriveRunner>,
    on_event: DeriveEventSink,
}

impl DeriveWorker {
    pub fn spawn(runner: Arc<dyn DeriveRunner>, on_event: DeriveEventSink) -> Arc<Self> {
        let worker = Arc::new(Self {
            state: Mutex::new(QueueState::default()),
            notify: Notify::new(),
            runner,
            on_event,
        });
        let loop_worker = worker.clone();
        tokio::spawn(async move {
            loop_worker.run_loop().await;
        });
        worker
    }

    fn lock_state(&self) -> MutexGuard<'_, QueueState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn enqueue(&self, job: DeriveJob) -> bool {
        if !sha1_hex(&job.hash) {
            return false;
        }
        let disk = recipe_status(&job.derived_root, &job.hash, job.recipe);
        if matches!(disk, DeriveState::Ready | DeriveState::Failed) {
            return false;
        }
        let key: JobKey = (job.project_id.clone(), job.hash.clone(), job.recipe);
        let event = DeriveEvent {
            project_id: job.project_id.clone(),
            hash: job.hash.clone(),
            recipe: job.recipe,
            state: DeriveState::Queued,
        };
        {
            let mut state = self.lock_state();
            if state.shutdown
                || state.known.contains(&key)
                || state.pending.len() >= MAX_QUEUE_ENTRIES
            {
                return false;
            }
            let seq = state.next_seq;
            state.next_seq = state.next_seq.saturating_add(1);
            state.known.insert(key.clone());
            state.pending.push(QueuedItem { key, seq, job });
        }
        self.notify.notify_one();
        (self.on_event)(event);
        true
    }

    pub fn pause(&self) {
        self.lock_state().paused = true;
    }

    pub fn resume(&self) {
        self.lock_state().paused = false;
        self.notify.notify_one();
    }

    pub fn is_paused(&self) -> bool {
        self.lock_state().paused
    }

    pub fn status_for(
        &self,
        project_id: &str,
        derived_root: &Path,
        hash: &str,
    ) -> HashDeriveStatus {
        let mut status = status_for_hash(derived_root, hash);
        let state = self.lock_state();
        let is_queued = |recipe| {
            state
                .known
                .contains(&(project_id.to_owned(), hash.to_owned(), recipe))
        };
        if status.poster == DeriveState::Missing && is_queued(DeriveRecipe::PosterV1) {
            status.poster = DeriveState::Queued;
        }
        if status.sprite == DeriveState::Missing && is_queued(DeriveRecipe::SpriteV1) {
            status.sprite = DeriveState::Queued;
        }
        if status.peaks == DeriveState::Missing && is_queued(DeriveRecipe::PeaksV1) {
            status.peaks = DeriveState::Queued;
        }
        if status.proxy == DeriveState::Missing && is_queued(DeriveRecipe::ProxyV1) {
            status.proxy = DeriveState::Queued;
        }
        status
    }

    pub fn shutdown(&self) {
        let cancel = {
            let mut state = self.lock_state();
            state.shutdown = true;
            state.pending.clear();
            state.known.clear();
            state.active_cancel.clone()
        };
        if let Some(token) = cancel {
            token.cancel();
        }
        self.notify.notify_waiters();
    }

    async fn run_loop(&self) {
        loop {
            let next = {
                let mut state = self.lock_state();
                if state.shutdown {
                    return;
                }
                if state.paused || state.pending.is_empty() {
                    None
                } else {
                    let best = state
                        .pending
                        .iter()
                        .enumerate()
                        .min_by_key(|(_, item)| (item.job.recipe, item.seq))
                        .map(|(idx, _)| idx)
                        .expect("non-empty pending");
                    let item = state.pending.swap_remove(best);
                    let cancel = CancelToken::new();
                    state.active = Some(item.key.clone());
                    state.active_cancel = Some(cancel.clone());
                    Some((item, cancel))
                }
            };
            let Some((item, cancel)) = next else {
                let notified = self.notify.notified();
                {
                    let state = self.lock_state();
                    if state.shutdown {
                        return;
                    }
                    if !state.paused && !state.pending.is_empty() {
                        continue;
                    }
                }
                notified.await;
                continue;
            };
            self.execute_item(item, cancel).await;
        }
    }

    async fn execute_item(&self, item: QueuedItem, cancel: CancelToken) {
        let outcome = self.runner.run(&item.job, cancel).await;
        let shutting_down = {
            let mut state = self.lock_state();
            state.active = None;
            state.active_cancel = None;
            state.known.remove(&item.key);
            state.shutdown
        };
        if shutting_down {
            return;
        }
        let final_state = match outcome {
            Ok(())
                if recipe_status(&item.job.derived_root, &item.job.hash, item.job.recipe)
                    == DeriveState::Ready =>
            {
                let _ = evict_to_cap(
                    &item.job.derived_root,
                    item.job.cap_bytes,
                    &item.job.referenced_hashes,
                );
                DeriveState::Ready
            }
            Ok(()) => {
                let _ = write_failed_marker(
                    &item.job.derived_root,
                    &item.job.hash,
                    item.job.recipe,
                    "derive finished without writing expected outputs",
                );
                DeriveState::Failed
            }
            Err(err) => {
                let _ = write_failed_marker(
                    &item.job.derived_root,
                    &item.job.hash,
                    item.job.recipe,
                    &err.stderr_tail,
                );
                DeriveState::Failed
            }
        };
        (self.on_event)(DeriveEvent {
            project_id: item.job.project_id,
            hash: item.job.hash,
            recipe: item.job.recipe,
            state: final_state,
        });
    }
}
