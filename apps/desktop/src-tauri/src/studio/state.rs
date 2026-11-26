//! Native project/client capabilities; no renderer value grants filesystem authority.
mod client_bindings;
mod lifecycle;
mod project_admission;
pub(crate) use client_bindings::ClientBinding;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Instant;

use exec_domain::reliability::ServiceError;
use tauri::AppHandle;

use super::authority::Grant;
use super::host::errors;
use super::host_bridge::HostBridge;
use crate::auth::AuthService;
use crate::daemon_supervisor::DaemonSupervisor;

pub(crate) struct Project {
    pub(crate) id: String,
    pub(crate) slug: String,
    /// The root `slug` resolves in: saved (`canvases/`) or an unsaved draft.
    pub(crate) root: super::files::Root,
    pub(crate) directory: PathBuf,
    /// Exec's private folder for this canvas: generation records and the recovery copy.
    pub(crate) wiring_dir: PathBuf,
    pub(crate) blob_dir: PathBuf,
    pub(crate) grant: Grant,
    pub(crate) generation: AtomicU64,
    pub(crate) clients: Mutex<HashMap<String, ClientBinding>>,
    pub(crate) saved_hashes: Mutex<HashMap<String, String>>,
    pub(crate) media: Mutex<HashMap<String, super::manifest::Media>>,
    pub(crate) active_generations: AtomicUsize,
    pub(crate) timeline_write: Arc<tokio::sync::Semaphore>,
    pub(crate) runs: Mutex<HashMap<String, RunBinding>>,
    pub(crate) touched: Mutex<Instant>,
    pub(crate) watcher: Mutex<Option<super::watcher::ProjectWatcher>>,
}

/// The daemon session a run owns. `None` is the only first-assignment expectation; every other value is
/// unresolved ownership that keeps the project retained and the singleton occupied.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum SessionSlot {
    None,
    Starting,
    Ready(String),
    Closing(String),
    Closed,
    Uncertain,
}

impl SessionSlot {
    pub(crate) fn unresolved(&self) -> bool {
        matches!(
            self,
            Self::Starting | Self::Ready(_) | Self::Closing(_) | Self::Uncertain
        )
    }
}

#[derive(Clone)]
pub(crate) struct RunBinding {
    pub(crate) project_id: String,
    pub(crate) thread_id: String,
    pub(crate) actor: String,
    pub(crate) local_epoch: u64,
    pub(crate) account_epoch: u64,
    pub(crate) phase: String,
    pub(crate) session: SessionSlot,
}

impl RunBinding {
    /// Not terminal (`unknown` is not terminal) or an unresolved session. Such a run keeps its project
    /// out of eviction and refuses a second reservation.
    pub(crate) fn blocks_replacement(&self) -> bool {
        !matches!(
            self.phase.as_str(),
            "completed" | "failed" | "stopped" | "undone"
        ) || self.session.unresolved()
    }
}

pub(crate) struct StudioState {
    pub(crate) app: AppHandle,
    pub(crate) auth: Arc<AuthService>,
    pub(crate) daemon: Arc<DaemonSupervisor>,
    pub(crate) host: Arc<HostBridge>,
    pub(crate) projects: Mutex<HashMap<String, Arc<Project>>>,
    pub(crate) opening: tokio::sync::Mutex<()>,
    pub(crate) admission: Arc<tokio::sync::Semaphore>,
    pub(crate) mcp_admission: Arc<tokio::sync::Semaphore>,
    pub(crate) io: Arc<tokio::sync::Semaphore>,
    pub(crate) blobs: Arc<super::blobs::BlobExchange>,
    pub(crate) fonts: Arc<super::fonts::FontCatalog>,
    pub(crate) media: Arc<super::media_registry::MediaRegistry>,
    pub(crate) media_leases: Arc<super::media_lease::MediaLeaseTable>,
    pub(crate) av_workers: Arc<super::media_scheme::AvWorkerPool>,
    pub(crate) derive: Arc<super::video::derive::LazyDeriveWorker>,
    pub(crate) jobs: Arc<super::video::job::registry::JobRegistry>,
    pub(crate) app_data_dir: PathBuf,
    pub(crate) generations: Arc<super::generation::GenerationRegistry>,
    pub(crate) file_operations: Arc<super::file_operations::Registry>,
    pub(crate) drops: super::file_operations::DropRegistry,
    pub(crate) closing: AtomicBool,
    pub(crate) tearing_down: AtomicBool,
    /// Held across a final publish so account teardown can wait for it to settle.
    pub(crate) epoch: AtomicU64,
    pub(crate) exit_phase: AtomicU8,
    pub(crate) close_owner: AtomicU64,
    pub(crate) retirements: Arc<tokio::sync::Notify>,
    pub(super) drawing_retirements:
        tokio::sync::mpsc::Sender<super::mcp::drawing_retirement::Retirement>,
}

impl StudioState {
    pub(crate) async fn blocking<T, F>(
        &self,
        deadline: super::deadline::Deadline,
        maximum: std::time::Duration,
        operation: F,
    ) -> Result<T, ServiceError>
    where
        T: Send + 'static,
        F: FnOnce() -> Result<T, ServiceError> + Send + 'static,
    {
        let permit = self
            .io
            .clone()
            .try_acquire_owned()
            .map_err(|_| errors::busy())?;
        let receipt = super::mcp::work::current();
        tokio::time::timeout(
            deadline.remaining(maximum)?,
            tauri::async_runtime::spawn_blocking(move || {
                let (_permit, _receipt) = (permit, receipt);
                operation()
            }),
        )
        .await
        .map_err(|_| errors::timeout())?
        .map_err(|_| errors::unavailable())?
    }

    pub(crate) fn require_epoch(&self, epoch: u64) -> Result<(), ServiceError> {
        if self.closing.load(Ordering::Acquire)
            || self.tearing_down.load(Ordering::Acquire)
            || self.epoch.load(Ordering::Acquire) != epoch
            || self.auth.transition_epoch() != epoch
        {
            return Err(errors::unavailable());
        }
        Ok(())
    }

    pub(crate) fn project(
        &self,
        id: &str,
        client_id: Option<&str>,
    ) -> Result<Arc<Project>, ServiceError> {
        let project = self
            .projects
            .lock()
            .map_err(|_| errors::unavailable())?
            .get(id)
            .cloned()
            .ok_or_else(not_open)?;
        self.require_epoch(project.grant.local_epoch)?;
        let generation = self.host.generation();
        if project.generation.load(Ordering::Acquire) != generation {
            return Err(errors::unavailable());
        }
        if let Some(client) = client_id {
            if project
                .clients
                .lock()
                .map_err(|_| errors::unavailable())?
                .get(client)
                .is_none_or(|binding| !binding.active(generation))
            {
                return Err(not_open());
            }
        }
        if let Ok(mut touched) = project.touched.lock() {
            *touched = Instant::now();
        }
        Ok(project)
    }

    /// Forgets one project that nobody holds, so a moved folder can be opened again under the same
    /// identity. A project that is not registered is already released; one still in use is `busy`.
    pub(crate) fn release_idle(&self, id: &str) -> Result<(), ServiceError> {
        if self.jobs.has_active_for_project(id) {
            return Err(errors::busy());
        }
        {
            let projects = self.projects.lock().map_err(|_| errors::unavailable())?;
            if projects.get(id).is_some_and(|project| !project.idle()) {
                return Err(errors::busy());
            }
        }
        self.derive.cancel_project(id);
        let mut projects = self.projects.lock().map_err(|_| errors::unavailable())?;
        if self.jobs.has_active_for_project(id) {
            return Err(errors::busy());
        }
        project_admission::release_idle(&mut projects, id)?;
        drop(projects);
        self.revoke_project_leases(id);
        Ok(())
    }

    pub(crate) fn admit(&self, project: Arc<Project>) -> Result<Arc<Project>, ServiceError> {
        self.require_epoch(project.grant.local_epoch)?;
        let (admitted, evicted) = {
            let mut projects = self.projects.lock().map_err(|_| errors::unavailable())?;
            project_admission::admit_checked(&mut projects, project, |id| {
                !self.jobs.has_active_for_project(id)
            })?
        };
        if let Some(id) = evicted {
            self.derive.cancel_project(&id);
            self.revoke_project_leases(&id);
        }
        Ok(admitted)
    }
}

impl Project {
    pub(crate) fn idle(&self) -> bool {
        self.clients.lock().is_ok_and(|clients| clients.is_empty())
            && self
                .runs
                .lock()
                .is_ok_and(|runs| !runs.values().any(RunBinding::blocks_replacement))
            && self.active_generations.load(Ordering::Acquire) == 0
            && self.timeline_write.available_permits() == 1
    }
}

fn not_open() -> ServiceError {
    ServiceError::new("not_found", "Open this canvas again to continue.", false)
}
