//! Cleanup-only ownership includes tombstones, but missing rows never prove absence.
use super::super::executor_select::ExecutorError;
use exec_domain::harness_host::runtime::{
    close_conversation_for_archive, close_conversation_for_durable_stop, interrupt_scoped_session,
    HarnessHostRuntime,
};
use exec_domain::store::Store;
use std::sync::Arc;
use tokio::runtime::Handle;

pub(super) fn stop_session(
    store: &Store,
    harness: Arc<HarnessHostRuntime>,
    runtime: &Handle,
    cid: &str,
    interrupt_only: bool,
) -> Result<(), ExecutorError> {
    let uid: String = store
        .lock_connection()
        .map_err(storage_error)?
        .query_row(
            "SELECT user_id FROM conversations WHERE id=?1",
            [cid],
            |row| row.get(0),
        )
        .map_err(|error| storage_error(error.to_string()))?;
    if interrupt_only {
        runtime.block_on(interrupt_scoped_session(harness, &uid, cid));
        return Ok(());
    }
    let durable = store
        .pending_owned_conversation_stop(&uid, cid)
        .map_err(storage_error)?;
    let acknowledgement = if durable {
        runtime.block_on(close_conversation_for_durable_stop(
            harness,
            uid,
            cid.to_string(),
        ))
    } else {
        runtime.block_on(close_conversation_for_archive(
            harness,
            uid,
            cid.to_string(),
        ))
    }
    .map_err(|error| ExecutorError::non_retryable("close_failed", error.message))?;
    if acknowledgement.session_id.as_deref() != Some(cid) {
        return Err(ExecutorError::non_retryable(
            "close_unconfirmed",
            "The coding agent stop was not confirmed.",
        ));
    }
    Ok(())
}

fn storage_error(error: String) -> ExecutorError {
    ExecutorError::non_retryable("conversation_unavailable", error)
}
