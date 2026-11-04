//! Serialized durable-session resumption.

use super::resume_prepared::resume_prepared;
use super::*;

/// A single renderer usually shares resume work before it reaches native code,
/// but the command boundary must preserve that invariant for simultaneous
/// sends or a second window as well. The lock is scoped to one conversation,
/// so unrelated coding agents still prepare concurrently.
pub async fn resume_harness_session_serialized(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    native_caller: Option<UserMcpCaller>,
) -> Result<SessionReadyResult, ServiceError> {
    super::user_mcp_admission::require_caller(
        &runtime.store,
        &user_id,
        &conversation_id,
        native_caller.as_ref(),
    )?;
    let gate = runtime.attachment_gate(&user_id, &conversation_id);
    let _preparing = gate.lock().await;
    resume_harness_session(runtime, tasks, user_id, conversation_id, native_caller).await
}

/// Restore the native attachment for one durable conversation.
///
/// Its serialized callers share this one validation, binding, and recovery
/// sequence for every way a conversation can become attached.
pub async fn resume_harness_session(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    native_caller: Option<UserMcpCaller>,
) -> Result<SessionReadyResult, ServiceError> {
    super::user_mcp_admission::require_caller(
        &runtime.store,
        &user_id,
        &conversation_id,
        native_caller.as_ref(),
    )?;
    let (binding, _admission) =
        active_binding_with_admission(&runtime, &user_id, &conversation_id).await?;
    resume_prepared(
        runtime,
        tasks,
        user_id,
        conversation_id,
        native_caller,
        binding,
    )
    .await
}

/// A renderer's cached session metadata is not proof that the current Host
/// process still owns the native attachment. Before admitting a new message,
/// restore the durable conversation when this Host epoch does not list it.
///
/// The check is only an optimization for live sessions. The per-conversation
/// gate makes a waiter recheck after the active preparation settles, so only
/// one request can start an attachment for this durable binding.
pub async fn ensure_harness_session_connected(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    conversation_id: String,
    native_caller: Option<UserMcpCaller>,
) -> Result<(), ServiceError> {
    super::user_mcp_admission::require_caller(
        &runtime.store,
        &user_id,
        &conversation_id,
        native_caller.as_ref(),
    )?;
    let gate = runtime.attachment_gate(&user_id, &conversation_id);
    let _preparing = gate.lock().await;
    let connected = runtime
        .current_session_ids(&user_id)
        .map(|session_ids| {
            session_ids
                .iter()
                .any(|session_id| session_id == &conversation_id)
        })
        .unwrap_or(false);
    if connected {
        return Ok(());
    }
    resume_harness_session(runtime, tasks, user_id, conversation_id, native_caller)
        .await
        .map(|_| ())
}

#[cfg(test)]
#[path = "resume_capacity_tests.rs"]
mod capacity_tests;
