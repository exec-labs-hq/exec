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
/// request. Native teardown runs under a bounded deadline before the attempt
/// settles to `stopped`. A failed close keeps the durable stop pending and
/// never reports that a still-running agent has stopped.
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

    // A durable stop is already recorded by the caller. Native cleanup must
    // succeed before the attempt is terminal, including tombstoned workspaces.
    if scope.interface_mode == "terminal" {
        if let Some(slot) = scope.terminal_slot_id.clone() {
            manager.close_supervised(&slot);
        }
    } else if let Some(conversation_id) = scope.conversation_id.clone() {
        let durable = store
            .pending_owned_conversation_stop(&user_id, &conversation_id)
            .map_err(|_| {
                ServiceError::new(
                    "storage_error",
                    "Saved work is unavailable. Try again.",
                    true,
                )
            })?;
        let close = async {
            if durable {
                crate::harness_host::runtime::close_conversation_for_durable_stop(
                    runtime.clone(),
                    user_id.clone(),
                    conversation_id,
                )
                .await
            } else {
                close_conversation_for_archive(runtime.clone(), user_id.clone(), conversation_id)
                    .await
            }
        };
        tokio::time::timeout(
            std::time::Duration::from_millis(STOP_TIMEOUT_MS as u64),
            close,
        )
        .await
        .map_err(|_| {
            ServiceError::new(
                "worker_stop_timeout",
                "Exec could not confirm that the coding agent stopped. Try again.",
                true,
            )
        })??;
    }
    let settle_store = store.clone();
    let settle_worker = worker_id.clone();
    let generation = scope.generation;
    blocking(move || {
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
