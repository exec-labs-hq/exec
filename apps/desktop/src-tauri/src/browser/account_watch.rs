//! Reclaim an earlier account's Task pages as soon as the account changes.
//!
//! Auth bumps `transition_epoch()` and then notifies `subscribe_session_changes()`. The first time a
//! page is fenced, one task starts listening. Each notification only queues `reclaim` on the main
//! thread, which checks the atomic fences already stored with the pages, so nothing here blocks Auth
//! or a WebKit callback, and an old page is hidden and closed without waiting for another command.
//! One watcher per process; it ends with the app.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::AppHandle;

use crate::auth::AuthService;

static STARTED: AtomicBool = AtomicBool::new(false);

/// Start the watcher once. Safe to call on every capture.
pub(crate) fn ensure_started(app: &AppHandle, auth: &Arc<AuthService>) {
    if STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    let (app, auth) = (app.clone(), auth.clone());
    tauri::async_runtime::spawn(async move {
        let mut changes = auth.subscribe_session_changes();
        while changes.changed().await.is_ok() {
            super::reclaim::reclaim_stale_account_pages(&app);
        }
    });
}
