//! Process-local ownership registry for active review runs.

use super::*;

pub struct ReviewCoordinator {
    pub(super) store: Arc<Store>,
    pub(super) runtime: Arc<HarnessHostRuntime>,
    pub(super) cloud: Arc<dyn CloudGateway>,
    pub(super) events: Arc<dyn EventSink>,
    pub(super) private_roots: PrivateRoots,
    /// Nothing from an earlier epoch is live, which is the entire liveness test
    /// after a restart. There is no startup handshake with old sessions,
    /// because old sessions do not survive the process that owned them.
    pub(super) process_epoch: String,
    live: Mutex<HashMap<String, LiveRun>>,
    /// Batches whose input is being captured and exported right now.
    ///
    /// A batch has no live runs until its reviewers start, and preparation is
    /// the longest part of a review. Without this, a second submission could
    /// reclaim the export a first submission was still writing.
    preparing: Mutex<HashSet<String>>,
}

impl ReviewCoordinator {
    pub fn new(
        store: Arc<Store>,
        runtime: Arc<HarnessHostRuntime>,
        capabilities: ReviewCapabilities,
    ) -> Self {
        Self {
            store,
            runtime,
            cloud: capabilities.cloud,
            events: capabilities.events,
            private_roots: capabilities.private_roots,
            process_epoch: uuid::Uuid::new_v4().to_string(),
            live: Mutex::new(HashMap::new()),
            preparing: Mutex::new(HashSet::new()),
        }
    }

    /// Protect one batch's directory for as long as the guard is held.
    pub(super) fn begin_preparing(self: &Arc<Self>, batch_id: &str) -> PreparationGuard {
        self.preparing
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(batch_id.to_owned());
        PreparationGuard {
            coordinator: self.clone(),
            batch_id: batch_id.to_owned(),
        }
    }

    pub(super) fn register(
        &self,
        run_id: &str,
        batch_id: &str,
        user_id: &str,
        stop: oneshot::Sender<()>,
    ) {
        self.live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(
                run_id.to_owned(),
                LiveRun {
                    batch_id: batch_id.to_owned(),
                    user_id: user_id.to_owned(),
                    stop: Some(stop),
                },
            );
    }

    pub(super) fn forget(&self, run_id: &str) {
        self.live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(run_id);
    }

    /// Ask one run to stop. Taking the sender is what makes Stop idempotent:
    /// the second request finds nothing to fire and returns quietly rather than
    /// reporting a failure the person cannot act on.
    ///
    /// `owner` bounds whose reviewers this may touch. A run id is not a secret -
    /// it travels through projections and events - so the registry, not the
    /// caller, decides whether the requester owns the run it named.
    pub(super) fn signal_stop(&self, run_id: &str, owner: Option<&str>) {
        let mut live = self
            .live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(entry) = live.get_mut(run_id) {
            if owner.is_some_and(|owner| owner != entry.user_id) {
                return;
            }
            if let Some(stop) = entry.stop.take() {
                let _ = stop.send(());
            }
        }
    }

    /// Batch identifiers this process currently has reviewers running for.
    ///
    /// Disk reclamation consults this so it can never remove the export a
    /// reviewer is reading at that moment.
    pub(super) fn live_batch_ids(&self) -> HashSet<String> {
        let mut batches: HashSet<String> = self
            .preparing
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        batches.extend(
            self.live
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .values()
                .map(|entry| entry.batch_id.clone()),
        );
        batches
    }

    /// Whether one run is being driven by a task in this process.
    ///
    /// The question Stop and recovery both ask: if nobody is driving it, the run
    /// cannot settle itself and has to be settled from outside.
    pub(super) fn is_live(&self, run_id: &str) -> bool {
        self.live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .contains_key(run_id)
    }

    /// Whether any reviewer in this batch is still running.
    ///
    /// Asked immediately after a run is removed from the registry, so "no"
    /// means this run was the last one and the batch's export can go.
    pub(super) fn batch_has_live_runs(&self, batch_id: &str) -> bool {
        self.live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .values()
            .any(|entry| entry.batch_id == batch_id)
    }

    pub(super) fn signal_stop_batch(&self, batch_id: &str, owner: Option<&str>) {
        self.signal_stop_matching(|entry| {
            entry.batch_id == batch_id && owner.is_none_or(|owner| owner == entry.user_id)
        });
    }

    /// Stop every live run this predicate selects.
    ///
    /// The registry lock is released before any sender fires: a stop handler
    /// runs on another task that will want this lock to remove its own entry.
    pub(super) fn signal_stop_matching(&self, matches: impl Fn(&LiveRun) -> bool) {
        let ids: Vec<String> = {
            let live = self
                .live
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            live.iter()
                .filter(|(_, entry)| matches(entry))
                .map(|(run_id, _)| run_id.clone())
                .collect()
        };
        for run_id in ids {
            self.signal_stop(&run_id, None);
        }
    }
}

/// Holds a batch's export safe from reclamation until preparation is over.
///
/// Released on every path out of preparation, including a refusal and a panic,
/// because a marker left behind would make its batch permanently unreclaimable.
pub(super) struct PreparationGuard {
    coordinator: Arc<ReviewCoordinator>,
    batch_id: String,
}

impl Drop for PreparationGuard {
    fn drop(&mut self) {
        self.coordinator
            .preparing
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&self.batch_id);
    }
}
