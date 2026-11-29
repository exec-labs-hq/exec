//! Opening, reading and reopening documents in the workspace center pane.
//!
//! The shape of this module follows one decision: the webview is never trusted
//! with a path. `open_document` validates a path against the registered
//! repository roots exactly once, opens it, and hands back a capability. Every
//! byte after that flows through `exec-doc://` from the descriptor that was open
//! at validation time.
//!
//! See `planning/technical-prds/2026-09-06-workspace-document-viewers.md`.

pub mod capability;
pub mod classify;
pub mod protocol;

use std::sync::Arc;

use crate::auth::AuthService;
use crate::daemon_supervisor::DaemonSupervisor;
use crate::reliability::ServiceError;

pub use capability::{DocumentRegistry, DocumentSource};

/// Opens a workspace document for reading and returns a capability for it.
///
/// The path is checked against the registered roots here and never again,
/// because after this point there is no path to check: the capability holds a
/// descriptor. That is the property that makes a later rename, replacement or
/// deletion unable to redirect reads.
#[tauri::command]
pub async fn open_document(
    path: String,
    generation: Option<GenerationIdentity>,
    personal: Option<PersonalIdentity>,
    registry: tauri::State<'_, Arc<DocumentRegistry>>,
    supervisor: tauri::State<'_, Arc<DaemonSupervisor>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<DocumentSource, ServiceError> {
    if auth.current_user_id().is_none() {
        return Err(ServiceError::new(
            "authentication_required",
            "Sign in to open repository files.",
            false,
        ));
    }
    if path.starts_with("/__exec_ssh__/")
        || generation
            .as_ref()
            .is_some_and(|g| crate::ssh_hosts::qualify::parse_remote_id(&g.repository_id).is_some())
        || personal
            .as_ref()
            .is_some_and(|p| crate::ssh_hosts::qualify::parse_remote_id(&p.thread_id).is_some())
    {
        return Err(ServiceError::new(
            "unsupported_on_ssh_host",
            "This preview is only available for projects stored on this Mac.",
            false,
        ));
    }
    let registry = registry.inner().clone();
    let supervisor = supervisor.inner().clone();

    // The engine owns the workspace list, so it authorizes the path. Opening
    // touches the filesystem, so both steps run off the UI thread under the
    // same finite budget every other filesystem command uses.
    crate::fs::run_finite_fs(move || {
        let grant: DocumentGrant = serde_json::from_value(supervisor.call(
            "authorize_document_path".to_owned(),
            serde_json::json!({ "path": path, "generation": generation, "personal": personal }),
        )?)
        .map_err(|_| ServiceError::internal())?;
        // `roots` travels with the path because the registry re-checks the
        // descriptor it actually opened, not the path it was asked for.
        if let Some(admitted) = &grant.admitted {
            registry.mint_admitted(
                &grant.path,
                &capability::Admitted {
                    device: admitted.device,
                    inode: admitted.inode,
                    size: admitted.size,
                    modified_ns: admitted
                        .modified_ns
                        .parse()
                        .map_err(|_| ServiceError::internal())?,
                },
            )
        } else if grant.exact_path {
            registry.mint_exact(&grant.path)
        } else {
            registry.mint(&grant.path, &grant.roots)
        }
    })
    .await
}

/// Library identity carries no filesystem authority by itself.
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct GenerationIdentity {
    repository_id: String,
    thread_id: Option<String>,
    generation_id: String,
}

/// A personal chat's file by opaque identity. Native re-derives and checks it; `path` stays empty.
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct PersonalIdentity {
    thread_id: String,
    resource_id: String,
    claim: Option<PersonalClaim>,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct PersonalClaim {
    worker_id: String,
    generation: i64,
    report_revision: i64,
}

#[derive(serde::Deserialize)]
struct DocumentGrant {
    path: std::path::PathBuf,
    roots: Vec<String>,
    #[serde(default)]
    exact_path: bool,
    /// Identity of the file the daemon checked; present for a personal chat file.
    #[serde(default)]
    admitted: Option<AdmittedFile>,
}

#[derive(serde::Deserialize)]
struct AdmittedFile {
    device: u64,
    inode: u64,
    size: u64,
    modified_ns: String,
}

/// Closes a document.
///
/// Idempotent by construction. A pane tears down in a fixed order and may
/// release a capability whose tab has already been dropped, so a second release
/// must be silent rather than an error the UI has to explain.
#[tauri::command]
pub async fn close_document(
    capability_id: String,
    registry: tauri::State<'_, Arc<DocumentRegistry>>,
) -> Result<(), ServiceError> {
    registry.release(&capability_id);
    Ok(())
}
