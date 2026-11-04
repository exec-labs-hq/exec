//! Runtime state and worktree authorization for Artifacts.
use std::path::PathBuf;
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use std::time::Duration;
use tauri::AppHandle;

use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use super::files::{directory, invalid, unavailable, ArtifactGrant};
use super::page::ArtifactPages;
use crate::auth::AuthService;
use crate::daemon_supervisor::DaemonSupervisor;

const MAX_CONCURRENT_OPS: usize = 8;
/// How long a command waits for a free slot before reporting busy. Bounded so a stuck
/// operation cannot grow an unbounded queue of waiting callers.
const ADMISSION_WAIT: Duration = Duration::from_secs(5);

#[derive(Deserialize)]
struct WorktreeAuthResponse {
    worktree_path: String,
    roots: Vec<String>,
    /// `read_only` only for an archived personal chat that was asked for as view only.
    #[serde(default)]
    access: Option<String>,
}

#[derive(Deserialize)]
struct DocumentPathGrant {
    path: PathBuf,
    roots: Vec<String>,
}

pub(crate) struct ArtifactState {
    pub(crate) app: AppHandle,
    pub(crate) auth: Arc<AuthService>,
    pub(crate) daemon: Arc<DaemonSupervisor>,
    pub(crate) admission: Arc<Semaphore>,
    /// Opened artifact views and the native pages showing them. See `page/mod.rs`.
    pub(crate) pages: ArtifactPages,
}

impl ArtifactState {
    pub(crate) fn new(
        app: AppHandle,
        auth: Arc<AuthService>,
        daemon: Arc<DaemonSupervisor>,
    ) -> Arc<Self> {
        Arc::new(Self {
            app,
            auth,
            daemon,
            admission: Arc::new(Semaphore::new(MAX_CONCURRENT_OPS)),
            pages: ArtifactPages::default(),
        })
    }

    /// Waits briefly for capacity; bursts queue instead of failing, a stall reports busy.
    pub(crate) async fn admit(&self) -> Result<OwnedSemaphorePermit, ServiceError> {
        tokio::time::timeout(ADMISSION_WAIT, self.admission.clone().acquire_owned())
            .await
            .map_err(|_| ServiceError::new("busy", "Exec is busy. Try again in a moment.", true))?
            .map_err(|_| unavailable())
    }

    pub(crate) async fn authorize_thread(
        &self,
        thread_id: &str,
    ) -> Result<ArtifactGrant, ServiceError> {
        self.authorize_thread_as(thread_id, false).await
    }

    /// For commands that only read or show: an archived personal chat answers with a view-only grant.
    pub(crate) async fn authorize_thread_readable(
        &self,
        thread_id: &str,
    ) -> Result<ArtifactGrant, ServiceError> {
        self.authorize_thread_as(thread_id, true).await
    }

    async fn authorize_thread_as(
        &self,
        thread_id: &str,
        allow_read_only: bool,
    ) -> Result<ArtifactGrant, ServiceError> {
        let trimmed = thread_id.trim();
        if trimmed.is_empty() || trimmed.len() > 256 {
            return Err(invalid("Choose a repository workspace."));
        }
        crate::auth::require_workspace_session(&self.app, &self.auth, Duration::from_secs(20))
            .await?;
        let supervisor = self.daemon.clone();
        let thread = trimmed.to_owned();
        let raw = tokio::task::spawn_blocking(move || {
            supervisor.authorize_studio_worktree(thread, None, allow_read_only)
        })
        .await
        .map_err(|_| unavailable())??;
        let response: WorktreeAuthResponse =
            serde_json::from_value(raw).map_err(|_| unavailable())?;
        let thread = trimmed.to_owned();
        tokio::task::spawn_blocking(move || {
            checked_grant(
                thread,
                response.worktree_path.into(),
                response.roots,
                response.access.as_deref() == Some("read_only"),
            )
        })
        .await
        .map_err(|_| unavailable())?
    }

    /// `conversation_id` is the tool call's own conversation, so a swarm worker in an
    /// isolated worktree is granted that one.
    pub(crate) fn authorize_thread_blocking(
        &self,
        thread_id: Option<&str>,
        conversation_id: Option<&str>,
        workspace_path: Option<&str>,
    ) -> Result<ArtifactGrant, ServiceError> {
        if let Some(tid) = thread_id.filter(|s| !s.trim().is_empty()) {
            let raw = self.daemon.authorize_studio_worktree(
                tid.trim().to_owned(),
                conversation_id.map(str::to_owned),
                false,
            )?;
            let response: WorktreeAuthResponse =
                serde_json::from_value(raw).map_err(|_| unavailable())?;
            return checked_grant(
                tid.trim().to_owned(),
                response.worktree_path.into(),
                response.roots,
                false,
            );
        }
        if let Some(path) = workspace_path.filter(|s| !s.trim().is_empty()) {
            let raw = self.daemon.call(
                "authorize_document_path".to_owned(),
                serde_json::json!({ "path": path }),
            )?;
            let grant: DocumentPathGrant =
                serde_json::from_value(raw).map_err(|_| unavailable())?;
            return checked_grant(String::new(), grant.path, grant.roots, false);
        }
        Err(unavailable())
    }
}

/// A worktree grant is only as good as the registered roots it must stay inside.
fn checked_grant(
    thread_id: String,
    worktree: PathBuf,
    roots: Vec<String>,
    read_only: bool,
) -> Result<ArtifactGrant, ServiceError> {
    let canonical =
        exec_domain::fs::ensure_registered_path(&worktree, &roots).map_err(|_| unavailable())?;
    Ok(ArtifactGrant {
        thread_id,
        worktree: directory(&canonical, false)?,
        roots,
        read_only,
    })
}
