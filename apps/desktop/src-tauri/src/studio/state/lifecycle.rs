use super::*;
use std::sync::atomic::AtomicU8;
use std::time::Duration;

use tauri::Manager;
use tokio::sync::mpsc;

use crate::studio::{events, file_operations, fonts::FontCatalog, host::paths};

impl StudioState {
    pub(crate) fn new(
        app: AppHandle,
        auth: Arc<AuthService>,
        daemon: Arc<DaemonSupervisor>,
    ) -> Result<Arc<Self>, ServiceError> {
        let epoch = auth.transition_epoch();
        let font_dir = app
            .path()
            .app_cache_dir()
            .map_err(|_| errors::unavailable())?
            .join("studio/fonts");
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|_| errors::unavailable())?;
        let launch = paths::resolve();
        let io = Arc::new(tokio::sync::Semaphore::new(16));
        let (sender, receiver) = mpsc::channel(128);
        let (drawing_retirements, retirements) =
            mpsc::channel(exec_mcp_protocol::limits::MAX_SESSIONS);
        let state: Arc<Self> = Arc::new_cyclic(|weak: &Weak<Self>| {
            let owner = weak.clone();
            let events: crate::studio::host::EventSink = Arc::new(move |generation, event| {
                if sender.try_send((generation, event)).is_err() {
                    // Losing an update cannot be hidden: force replicas through their state-vector reopen.
                    if let Some(state) = owner.upgrade() {
                        state.host.fail_current(generation);
                    }
                }
            });
            let owner = weak.clone();
            let operation_events = Arc::new(
                move |operation: &file_operations::Operation, status: file_operations::Status| {
                    if let Some(state) = owner.upgrade() {
                        crate::studio::events::operation(&state, operation, status);
                    }
                },
            );
            let owner = weak.clone();
            let derive_events: crate::studio::video::derive::queue::DeriveEventSink =
                Arc::new(move |event| {
                    if let Some(state) = owner.upgrade() {
                        if state.require_epoch(state.auth.transition_epoch()).is_ok() {
                            if let Ok(payload) = serde_json::to_value(&event) {
                                crate::studio::popout::emit_studio(
                                    &state.app,
                                    "studio://derived",
                                    payload,
                                );
                            }
                        }
                    }
                });
            let derive = Arc::new(crate::studio::video::derive::LazyDeriveWorker::new(
                Arc::new(crate::studio::video::derive::HelperDeriveRunner::new(
                    app_data_dir.clone(),
                )),
                derive_events,
            ));
            Self {
                app,
                auth,
                daemon,
                host: HostBridge::new(launch, epoch, events),
                projects: Mutex::new(HashMap::new()),
                opening: tokio::sync::Mutex::new(()),
                admission: Arc::new(tokio::sync::Semaphore::new(16)),
                mcp_admission: Arc::new(tokio::sync::Semaphore::new(16)),
                io: io.clone(),
                blobs: super::super::blobs::BlobExchange::new(io.clone()),
                fonts: FontCatalog::new(font_dir),
                media: crate::studio::media_registry::MediaRegistry::new(),
                media_leases: crate::studio::media_lease::MediaLeaseTable::new(),
                av_workers: crate::studio::media_scheme::AvWorkerPool::new(),
                derive,
                jobs: crate::studio::video::job::registry::JobRegistry::new(Arc::new(
                    crate::keep_awake::KeepAwake::default(),
                )),
                app_data_dir,
                generations: crate::studio::generation::GenerationRegistry::new(),
                file_operations: file_operations::Registry::new(operation_events),
                drops: file_operations::DropRegistry::default(),
                closing: AtomicBool::new(false),
                tearing_down: AtomicBool::new(false),
                epoch: AtomicU64::new(epoch),
                exit_phase: AtomicU8::new(0),
                close_owner: AtomicU64::new(0),
                retirements: Arc::new(tokio::sync::Notify::new()),
                drawing_retirements,
            }
        });
        events::start(Arc::downgrade(&state), receiver);
        super::super::mcp::drawing_retirement::start(Arc::downgrade(&state), retirements);
        crate::studio::client_cleanup::start(Arc::downgrade(&state), state.retirements.clone());
        state.watch_account();
        Ok(state)
    }

    fn watch_account(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        let mut changes = self.auth.subscribe_session_changes();
        tauri::async_runtime::spawn(async move {
            while changes.changed().await.is_ok() {
                let Some(state) = weak.upgrade() else {
                    return;
                };
                let next = state.auth.transition_epoch();
                if state.epoch.load(Ordering::Acquire) == next {
                    continue;
                }
                // No new-account command may observe the previous connection during its flush.
                state.tearing_down.store(true, Ordering::Release);
                let previous = state.host.capture_current();
                state.host.fence(next, false);
                state.file_operations.fence();
                state.drops.fence();
                state.media.clear();
                state.media_leases.revoke_all();
                state.derive.shutdown();
                if let Some(active) = state
                    .jobs
                    .list()
                    .into_iter()
                    .find(|j| !j.state.is_terminal())
                {
                    let _ = state.jobs.cancel(&active.job_id);
                }
                // Native retirement is independent of old-host generation metadata.
                crate::studio::popout::emit_studio(
                    &state.app,
                    "studio://retired",
                    serde_json::json!({}),
                );
                state.host.shutdown(Duration::from_secs(5)).await;
                // The bounded flush never proves exit. In-progress startup keeps
                // its own admission, and all old owners survive until it settles.
                state.host.wait_stopped().await;
                if let Some(previous) = previous {
                    while !previous.has_exited() {
                        previous.wait_for_exit(Duration::from_millis(250)).await;
                    }
                }
                let projects = std::mem::take(
                    &mut *state
                        .projects
                        .lock()
                        .unwrap_or_else(|error| error.into_inner()),
                );
                if let Ok(permit) = state.io.clone().acquire_owned().await {
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        let _permit = permit;
                        drop(projects);
                    })
                    .await;
                }
                if state.closing.load(Ordering::Acquire) {
                    return;
                }
                let latest = state.auth.transition_epoch();
                state.host.fence(latest, false);
                state.epoch.store(latest, Ordering::Release);
                state.tearing_down.store(false, Ordering::Release);
            }
        });
    }

    /// Called by ExitRequested: atomics only before scheduling one off-callback worker.
    pub(crate) fn request_exit(self: &Arc<Self>, code: Option<i32>, api: &tauri::ExitRequestApi) {
        if !self.host.has_started()
            || self
                .exit_phase
                .compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
        {
            return;
        }
        self.closing.store(true, Ordering::Release);
        self.host.fence(self.auth.transition_epoch(), true);
        // Tauri's implementation uses an internal channel; contain its possible shutdown panic.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| api.prevent_exit()));
        let owner = self.clone();
        tauri::async_runtime::spawn(async move {
            let cleanup = async {
                owner.file_operations.fence();
                owner.drops.fence();
                owner.media.clear();
                owner.media_leases.revoke_all();
                owner.derive.shutdown();
                if let Some(active) = owner
                    .jobs
                    .list()
                    .into_iter()
                    .find(|j| !j.state.is_terminal())
                {
                    let _ = owner.jobs.cancel(&active.job_id);
                }
                owner.host.shutdown(Duration::from_millis(4_800)).await;
            };
            let _ = tokio::time::timeout(Duration::from_secs(5), cleanup).await;
            owner.exit_phase.store(2, Ordering::Release);
            owner.app.exit(code.unwrap_or(0));
        });
    }

    pub(crate) fn revoke_project_leases(&self, project_id: &str) {
        self.media_leases.revoke_project(project_id);
    }
}
