use std::sync::Arc;

use crate::paths::VisibleRoots;
use crate::store::loops::ClaimedJob;
use crate::store::Store;

use super::locks::{release_workspace_lock, workspace_lock};
use super::settlement::Settlement;
use super::workflow::prepare_holding_workspace;

/// Prepare one Run.
///
/// Runs off the UI thread. Every database call is a short transaction and every
/// filesystem or Git step happens between them, never inside one.
pub async fn prepare(
    visible: VisibleRoots,
    store: Arc<Store>,
    user_id: String,
    job: ClaimedJob,
) -> Settlement {
    // One holder per workspace, for as long as this task might touch it. A
    // reclaiming worker therefore waits for the previous one to finish rather
    // than racing it through `git worktree remove`. The workspace belongs to
    // the Loop, so this also serializes two Runs of the same Loop.
    let lock_key = crate::store::loops::loop_workspace_thread_id(&job.run.loop_id);
    let lock = workspace_lock(&lock_key);
    let held = lock.lock().await;
    let settlement = prepare_holding_workspace(visible, store, user_id, job).await;
    drop(held);
    release_workspace_lock(&lock_key);
    settlement
}
