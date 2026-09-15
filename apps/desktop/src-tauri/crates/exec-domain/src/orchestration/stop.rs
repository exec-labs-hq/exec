use std::sync::Arc;

use crate::event_sink::EventSink;
use crate::harness_host::runtime::{close_conversation_for_archive, HarnessHostRuntime};
use crate::pty::PtyManager;
use crate::reliability::ServiceError;
use crate::store::Store;

use super::events::notify_changed_with_sink;
use super::support::{blocking, now_ms, worker_unavailable};

/// Stop one running worker: end its native turn and settle its attempt once.
///
/// The tab, the transcript, and any worktree changes are preserved. Stopping is
/// an authoritative terminal event, so the worker settles to `stopped` rather
/// than being left to look quiet forever.
pub async fn stop_worker(
    events: &dyn EventSink,
    runtime: Arc<HarnessHostRuntime>,
    store: Arc<Store>,
    manager: Arc<PtyManager>,
    user_id: String,
    worker_id: String,
) -> Result<(), ServiceError> {
    let scope_store = store.clone();
    let scope_user = user_id.clone();
    let scope_worker = worker_id.clone();
    let scope = blocking(move || scope_store.worker_scope(&scope_user, &scope_worker))
        .await?
        .ok_or_else(worker_unavailable)?;

    if scope.interface_mode == "terminal" {
        // A terminal worker is an app-owned process. Killing its PTY is what
        // stops the agent and frees the shared worktree; the reader's own
        // settle is a fenced no-op after the authoritative stop below.
        if let Some(slot) = scope.terminal_slot_id.clone() {
            manager.close_supervised(&slot);
        }
    } else if let Some(conversation_id) = scope.conversation_id.clone() {
        // Best effort: the vendor process may already be gone, and a close that
        // finds nothing to close is still a clean stop.
        let _ =
            close_conversation_for_archive(runtime.clone(), user_id.clone(), conversation_id).await;
    }
    let settle_store = store.clone();
    let settle_worker = worker_id.clone();
    let generation = scope.generation;
    blocking(move || {
        settle_store.settle_worker_attempt(
            &settle_worker,
            generation,
            "stopped",
            Some("user_stopped"),
            now_ms(),
        )
    })
    .await?;
    notify_changed_with_sink(events, &scope.thread_id);
    Ok(())
}
