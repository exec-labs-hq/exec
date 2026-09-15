use std::collections::HashMap;
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use super::super::index::SessionIndex;
use super::super::integrations::SessionSourceKind;
use super::super::types::{CatalogRow, MAX_SNAPSHOTS, PROVIDER_DEADLINE_MS};
use super::observability::record_refresh;
use super::types::{RefreshContext, Snapshot, SnapshotKey};

/// The catalog service. Held as Tauri managed state.
///
/// Every method is blocking and is called from a bounded worker. None of them
/// may run on the UI main thread.
pub struct AgentSessionCatalog {
    pub index: SessionIndex,
    /// Most recently used last. Bounded by `MAX_SNAPSHOTS`.
    snapshots: Mutex<Vec<Arc<Snapshot>>>,
    pub generation: AtomicU64,
    /// One refresh per scope. A caller that arrives while a refresh is running
    /// waits for it and then uses its result, rather than repeating the same
    /// walk of the same directories immediately afterwards.
    refresh_locks: Mutex<HashMap<SnapshotKey, Arc<Mutex<()>>>>,
}

impl AgentSessionCatalog {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            index: SessionIndex::new(),
            snapshots: Mutex::new(Vec::new()),
            generation: AtomicU64::new(1),
            refresh_locks: Mutex::new(HashMap::new()),
        })
    }

    /// The current snapshot for one scope, if one has been built.
    pub fn snapshot(&self, key: &SnapshotKey) -> Option<Arc<Snapshot>> {
        let snapshots = self.snapshots.lock().ok()?;
        snapshots
            .iter()
            .find(|snapshot| &snapshot.key == key)
            .cloned()
    }

    /// Find a row by token across any cached snapshot belonging to this user.
    ///
    /// This prevents a scope mismatch (e.g. an "All Projects" token looked up
    /// under a specific repository, or vice versa) from falsely failing when
    /// the session was already admitted and cached for the same authenticated user.
    pub fn find_row_for_user(
        &self,
        user_id: &str,
        token: &str,
    ) -> Option<(Arc<Snapshot>, CatalogRow)> {
        let snapshots = self.snapshots.lock().ok()?;
        for snapshot in snapshots.iter().rev() {
            if snapshot.key.user_id == user_id {
                if let Some(row) = snapshot.row(token) {
                    return Some((snapshot.clone(), row.clone()));
                }
            }
        }
        None
    }

    /// Drop everything belonging to one account.
    ///
    /// Called when the signed-in user changes. Tokens, rows, and the private
    /// paths behind them stop existing at that moment rather than waiting to
    /// age out of an eight-entry cache.
    pub fn forget_user(&self, user_id: &str) {
        if let Ok(mut snapshots) = self.snapshots.lock() {
            snapshots.retain(|snapshot| snapshot.key.user_id != user_id);
        }
        if let Ok(mut locks) = self.refresh_locks.lock() {
            locks.retain(|key, _| key.user_id != user_id);
        }
    }

    /// Rebuild one scope's snapshot, or adopt the result of a refresh that was
    /// already running.
    ///
    /// **Blocking.**
    ///
    /// The second caller genuinely joins. An earlier version only serialized:
    /// it waited for the lock and then walked every provider directory again,
    /// which turned two clicks on Refresh into two full scans back to back. The
    /// arrival time is recorded before the wait, so after acquiring the lock a
    /// snapshot published *during* the wait is known to be fresher than this
    /// request and is adopted as-is.
    pub fn refresh(&self, context: RefreshContext) -> Arc<Snapshot> {
        let arrived_at = Instant::now();
        let lock = self.refresh_lock(&context.key);
        // A poisoned refresh lock must not make the surface permanently
        // unusable: the guard's contents are `()`, so recovering it loses
        // nothing that could be half-written.
        let _guard = lock.lock().unwrap_or_else(|error| error.into_inner());

        if let Some(existing) = self.snapshot(&context.key) {
            // A waiter may have resolved Settings after the refresh it joined
            // began. It may adopt that work only when the resulting snapshot
            // was built for the same enabled set; otherwise it must rebuild so
            // a just-disabled integration cannot briefly reappear.
            if existing.built_at_instant >= arrived_at
                && existing.matches_enabled_integrations(&context.enabled_integrations)
            {
                return existing;
            }
        }

        let started = Instant::now();
        // Every enabled integration starts before we wait for any one of them.
        // This prevents a slow earlier reader from starving a later integration.
        // Each reader also receives its own short deadline, so the refresh has a
        // bounded latency even when one provider's local files are pathological.
        let reports = std::thread::scope(|scope| {
            let mut workers = Vec::new();
            // Unsupported integrations are visible through coverage, but have
            // no reviewed local-history reader. Skipping them here keeps the
            // worker count bounded by the compiled source set even when a
            // person has many custom terminal agents.
            for integration in context.enabled_integrations.iter().filter(|integration| {
                !matches!(integration.session_source, SessionSourceKind::Unsupported)
            }) {
                let index = &self.index;
                let home = &context.home;
                let integration = integration.clone();
                let deadline =
                    started + std::time::Duration::from_millis(PROVIDER_DEADLINE_MS as u64);
                workers.push(
                    scope.spawn(move || index.refresh_integration(&integration, home, deadline)),
                );
            }
            workers
                .into_iter()
                .filter_map(|worker| worker.join().ok().flatten())
                .collect::<Vec<_>>()
        });

        let snapshot = Arc::new(self.build(context, &reports));
        record_refresh(&reports, &snapshot, started.elapsed().as_millis());
        self.publish(snapshot.clone());
        snapshot
    }

    fn refresh_lock(&self, key: &SnapshotKey) -> Arc<Mutex<()>> {
        let mut locks = self
            .refresh_locks
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        // Bounded by the same policy as snapshots: a machine cannot accumulate
        // one lock per repository it has ever opened. A lock somebody is still
        // holding or waiting on is never dropped.
        if locks.len() > MAX_SNAPSHOTS * 4 {
            locks.retain(|entry, lock| entry == key || Arc::strong_count(lock) > 1);
        }
        locks
            .entry(key.clone())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    fn publish(&self, snapshot: Arc<Snapshot>) {
        let Ok(mut snapshots) = self.snapshots.lock() else {
            return;
        };
        snapshots.retain(|existing| existing.key != snapshot.key);
        snapshots.push(snapshot);
        while snapshots.len() > MAX_SNAPSHOTS {
            snapshots.remove(0);
        }
    }
}
