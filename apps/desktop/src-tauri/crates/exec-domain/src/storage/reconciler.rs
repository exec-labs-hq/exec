//! Bounded startup cleanup for paths Exec exclusively owns.

use std::sync::Arc;
use std::time::Duration;

use crate::paths::{PrivateRoots, VisibleRoots};
use crate::store::Store;

mod artifacts;
mod roots;
mod worktree_lifecycle;
mod worktrees;

pub(super) const RECONCILE_BUDGET: Duration = Duration::from_secs(2);

pub async fn run(store: Arc<Store>, visible: VisibleRoots, private: PrivateRoots) {
    let reconcile_store = store.clone();
    let reconcile_visible = visible.clone();
    let reconcile_private = private.clone();
    if let Err(error) = tokio::task::spawn_blocking(move || {
        roots::reconcile(&reconcile_store, &reconcile_visible, &reconcile_private)
    })
    .await
    .unwrap_or_else(|_| Err("storage reconciliation worker stopped".into()))
    {
        eprintln!("[storage] reconciliation deferred: {error}");
    }
    if let Err(error) =
        worktree_lifecycle::cleanup_legacy_plan_scopes(store.clone(), visible.clone()).await
    {
        eprintln!("[storage] legacy plan cleanup deferred: {error}");
    }
    if let Err(error) = worktrees::migrate_worktree_paths(store, visible).await {
        eprintln!("[storage] worktree path migration deferred: {error}");
    }
}
