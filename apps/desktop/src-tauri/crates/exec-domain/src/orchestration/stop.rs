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
        // A person can end a worker that is stuck after an uncertain parent
        // answer.  Resolve its active question first so it cannot remain in
        // `answering` until the twenty-four-hour timeout after the attempt is
        // already terminal.
        settle_store.cancel_worker_question(&settle_worker, generation, now_ms())?;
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

/// Settle every active worker attached to a cancelled conversation.
///
/// The database transition happens before session teardown, so a slow or
/// failed vendor interrupt cannot leave the Console claiming that cancelled
/// work is still running. Teardown remains best-effort after that durable
/// boundary because it cannot make a stopped attempt live again.
pub async fn stop_workers_for_conversation(
    events: &dyn EventSink,
    runtime: Arc<HarnessHostRuntime>,
    store: Arc<Store>,
    manager: Arc<PtyManager>,
    user_id: String,
    conversation_id: String,
) -> Result<Vec<crate::store::orchestration::SettledConversationWorker>, ServiceError> {
    let settle_store = store.clone();
    let settle_user = user_id.clone();
    let settle_conversation = conversation_id;
    let settled = blocking(move || {
        settle_store.settle_active_workers_for_conversation(
            &settle_user,
            &settle_conversation,
            now_ms(),
        )
    })
    .await?;

    for worker in &settled {
        if let Err(error) = stop_worker(
            events,
            runtime.clone(),
            store.clone(),
            manager.clone(),
            user_id.clone(),
            worker.worker_id.clone(),
        )
        .await
        {
            eprintln!(
                "[orchestration] cancelled worker teardown failed for {}: {error:?}",
                worker.worker_id
            );
        }
    }
    Ok(settled)
}
