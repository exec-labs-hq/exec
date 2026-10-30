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

    if scope.interface_mode == "external" {
        let stop_store = store.clone();
        let stop_user = user_id.clone();
        let stop_worker = worker_id.clone();
        let generation = scope.generation;
        let closed = blocking(move || {
            stop_store.close_external_session_for_worker(
                &stop_user,
                &stop_worker,
                generation,
                now_ms(),
            )
        })
        .await?;
        if !closed {
            return Err(worker_unavailable());
        }
        notify_changed_with_sink(events, &scope.thread_id);
        return Ok(());
    }

    // A durable stop is already recorded by the caller. Native cleanup must
    // succeed before the attempt is terminal, including tombstoned workspaces.
    if scope.attempt_state != "admitting"
        && scope.terminal_slot_id.is_none()
        && scope.conversation_id.is_none()
    {
        return Err(ServiceError::new(
            "worker_stop_unconfirmed",
            "Exec could not confirm that the coding agent stopped. Try again.",
            true,
        ));
    }
    if scope.interface_mode == "terminal" {
        if let Some(slot) = scope.terminal_slot_id.clone() {
            let close_manager = manager.clone();
            tokio::task::spawn_blocking(move || close_manager.close_supervised_confirmed(&slot))
                .await
                .map_err(|_| ServiceError::internal())??;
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
                    conversation_id.clone(),
                )
                .await
            } else {
                close_conversation_for_archive(
                    runtime.clone(),
                    user_id.clone(),
                    conversation_id.clone(),
                )
                .await
            }
        };
        let acknowledgement = tokio::time::timeout(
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
        if acknowledgement.session_id.as_deref() != Some(conversation_id.as_str()) {
            return Err(ServiceError::new(
                "worker_stop_unconfirmed",
                "Exec could not confirm that the coding agent stopped. Try again.",
                true,
            ));
        }
    }
    let settle_store = store.clone();
    let settle_worker = worker_id.clone();
    let generation = scope.generation;
    blocking(move || {
        settle_store.settle_confirmed_worker_stop(&settle_worker, generation, now_ms())
    })
    .await?;

    notify_changed_with_sink(events, &scope.thread_id);
    Ok(())
}

/// Stop every active worker attached to a cancelled conversation.
/// Failed teardown leaves the attempt and lease intact for a durable retry.
pub async fn stop_workers_for_conversation(
    events: &dyn EventSink,
    runtime: Arc<HarnessHostRuntime>,
    store: Arc<Store>,
    manager: Arc<PtyManager>,
    user_id: String,
    conversation_id: String,
) -> Result<Vec<crate::store::orchestration::ConversationWorker>, ServiceError> {
    let lookup_store = store.clone();
    let lookup_user = user_id.clone();
    let workers = blocking(move || {
        lookup_store.active_workers_for_conversation(&lookup_user, &conversation_id)
    })
    .await?;
    for worker in &workers {
        stop_worker(
            events,
            runtime.clone(),
            store.clone(),
            manager.clone(),
            user_id.clone(),
            worker.worker_id.clone(),
        )
        .await?;
    }
    Ok(workers)
}
