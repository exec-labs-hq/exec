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

use std::path::Path;
use std::sync::Arc;

use crate::auth::AuthService;
use crate::fs::ensure_registered_path;
use crate::reliability::ServiceError;
use crate::store::Store;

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
    registry: tauri::State<'_, Arc<DocumentRegistry>>,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<DocumentSource, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(|| {
        ServiceError::new(
            "authentication_required",
            "Sign in to open repository files.",
            false,
        )
    })?;
    let registry = registry.inner().clone();
    let store = store.inner().clone();

    // Opening touches the filesystem, so it runs off the UI thread under the
    // same finite budget every other filesystem command uses.
    crate::fs::run_finite_fs(move || {
        let roots = store
            .registered_roots(&user_id)
            .map_err(|_| ServiceError::internal())?;
        let resolved = ensure_registered_path(Path::new(&path), &roots)
            .map_err(|_| ServiceError::new("io_failed", "This file is unavailable.", true))?;
        // `roots` travels with the path because the registry re-checks the
        // descriptor it actually opened, not the path it was asked for.
        registry.mint(&resolved, &roots)
    })
    .await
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
