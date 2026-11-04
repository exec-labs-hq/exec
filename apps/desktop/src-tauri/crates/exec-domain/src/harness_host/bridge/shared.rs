use super::*;

/// Shared state the command surface, the reader thread, and teardown all need.
pub(super) struct Shared {
    pub(super) writer: Arc<HostWriter>,
    pub(super) pending: Mutex<PendingMap>,
    pub(super) sequences: Mutex<SequenceGuard>,
    pub(super) counters: Mutex<BridgeCounters>,
    pub(super) observer: Arc<dyn EventObserver>,
    pub(super) child: Mutex<Option<Child>>,
    /// Keeps the child's group in the global registry for exit teardown.
    pub(super) _tracked: Mutex<Option<TrackedChildGroup>>,
    pub(super) ready: OnceLock<HostReady>,
    pub(super) shutting_down: Mutex<bool>,
    pub(super) terminal: AtomicBool,
    pub(super) reader_finished: (Mutex<bool>, Condvar),
    /// Physical stop facts of this epoch; independent of `Shared`, retained by Canvas slots.
    pub(super) stop: Arc<StopWitness>,
    pub(super) next_request_id: Mutex<u64>,
    pub(super) quarantined_sessions: Mutex<HashSet<String>>,
    pub(super) active_turns: Mutex<HashMap<String, String>>,
    pub(super) binding_generations: Mutex<HashMap<String, i64>>,
    /// Only successful durable bindings; removed with the live attachment.
    pub(super) durable_ready: Mutex<HashMap<String, protocol::SessionReadyResult>>,
    pub(super) content_worker: ContentWorker,
    pub(super) self_ref: OnceLock<std::sync::Weak<Shared>>,
}

impl Shared {
    /// Ready session bindings known to this epoch, quarantined ones included.
    /// Core separately owns pending startups, including in-flight user requests.
    pub(super) fn physical_session_ids(&self) -> Vec<String> {
        if self.terminal.load(Ordering::Acquire) {
            return Vec::new();
        }
        let mut ids: Vec<String> = self
            .binding_generations
            .lock()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        ids.sort();
        ids
    }

    pub(super) fn current_session_ids(&self) -> Vec<String> {
        if self.terminal.load(Ordering::Acquire) {
            return Vec::new();
        }
        let generations = self.binding_generations.lock().unwrap();
        let quarantined = self.quarantined_sessions.lock().unwrap();
        let mut ids: Vec<String> = generations
            .keys()
            .filter(|session_id| !quarantined.contains(*session_id))
            .cloned()
            .collect();
        ids.sort();
        ids
    }
}
