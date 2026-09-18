use std::sync::Arc;

use crate::event_sink::EventSink;
use crate::harness_host::runtime::{close_conversation_for_archive, HarnessHostRuntime};
use crate::pty::PtyManager;
use crate::reliability::ServiceError;
use crate::store::Store;

use super::delegation_policy::STOP_TIMEOUT_MS;
use super::events::notify_changed_with_sink;
use super::support::{blocking, now_ms, worker_unavailable};

/// Stop one running worker: end its native turn and settle its attempt once.
///
/// Cancellation is a bounded durable state transition, not a best-effort UI
/// request. The attempt settles to `stopped` first - and that settlement
/// writes the terminal mailbox receipt in the same transaction - so a
/// disconnected caller or a hung provider can never leave the parent turn
/// working; runtime teardown then runs under an independent bounded deadline.
/// The tab, transcript, and worktree changes are kept.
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

    // Persist cancellation intent before touching the runtime.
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

    if scope.interface_mode == "terminal" {
        // A terminal worker is an app-owned process. Killing its PTY is what
        // stops the agent and frees the shared worktree.
        if let Some(slot) = scope.terminal_slot_id.clone() {
            manager.close_supervised(&slot);
        }
    } else if let Some(conversation_id) = scope.conversation_id.clone() {
        // Bounded teardown: a hung provider interrupt must not leave the
        // parent turn working. The bound lives in delegation policy next to
        // every other delegation deadline.
        let _ = tokio::time::timeout(
            std::time::Duration::from_millis(STOP_TIMEOUT_MS as u64),
            close_conversation_for_archive(runtime.clone(), user_id.clone(), conversation_id),
        )
        .await;
    }
    notify_changed_with_sink(events, &scope.thread_id);
    Ok(())
}
