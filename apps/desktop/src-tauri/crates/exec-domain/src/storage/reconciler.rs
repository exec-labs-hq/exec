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
    if tokio::task::spawn_blocking(move || {
        roots::reconcile(&reconcile_store, &reconcile_visible, &reconcile_private)
    })
    .await
    .unwrap_or_else(|_| Err("storage reconciliation worker stopped".into()))
    .is_err()
    {
        tracing::warn!(target: "storage", "reconciliation deferred");
    }
    if worktrees::migrate_worktree_paths(store, visible)
        .await
        .is_err()
    {
        tracing::warn!(target: "storage", "worktree path migration deferred");
    }
}
