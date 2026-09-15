use std::path::Path;
use std::sync::Arc;

use crate::event_sink::{emit, EventScope, EventSink};
use crate::store::Store;

use super::super::PassOutcome;
use super::pins::{forget, prune_pins};
use super::workspace::{reclaim, Reclaimed};

/// How long a Run's workspace is kept before it is reclaimed.
const RETENTION_MS: i64 = 14 * 24 * 60 * 60 * 1000;
/// Workspaces one Project keeps regardless of age.
const KEEP_PER_PROJECT: i64 = 10;
/// Grace period before an unbacked reservation is forgotten.
const UNBACKED_GRACE_MS: i64 = 5 * 60 * 1000;
/// Workspaces reclaimed per bounded pass.
const RECLAIMED_PER_PASS: usize = 3;

/// One bounded reaper pass.
pub async fn pass(events: &dyn EventSink, store: &Arc<Store>, user_id: &str) -> PassOutcome {
    let now_ms = chrono::Utc::now().timestamp_millis();

    let list_store = store.clone();
    let list_user = user_id.to_string();
    let Ok(Ok(unbacked)) = tokio::task::spawn_blocking(move || {
        list_store.unbacked_loop_reservations(&list_user, now_ms - UNBACKED_GRACE_MS)
    })
    .await
    else {
        return Err("reclaim_query_failed");
    };

    let list_store = store.clone();
    let list_user = user_id.to_string();
    let Ok(Ok(candidates)) = tokio::task::spawn_blocking(move || {
        list_store.reclaimable_loop_workspaces(&list_user, RETENTION_MS, KEEP_PER_PROJECT, now_ms)
    })
    .await
    else {
        return Err("reclaim_query_failed");
    };

    let mut failed = false;
    let mut reclaimed_any = false;

    for candidate in unbacked {
        if Path::new(&candidate.worktree_path).exists() {
            continue;
        }
        match forget(store, user_id, &candidate.loop_id).await {
            true => reclaimed_any = true,
            false => failed = true,
        }
    }

    for candidate in candidates.into_iter().take(RECLAIMED_PER_PASS) {
        match reclaim(&candidate).await {
            Reclaimed::Removed => {
                prune_pins(store, user_id, &candidate.repository_path).await;
                if forget(store, user_id, &candidate.loop_id).await {
                    reclaimed_any = true;
                } else {
                    failed = true;
                }
            }
            Reclaimed::Keep => {}
            Reclaimed::Failed => failed = true,
        }
    }
    if reclaimed_any {
        emit(events, EventScope::Everyone, "exec://loops-changed", ());
    }
    if failed {
        return Err("reclaim_failed");
    }
    Ok(())
}
