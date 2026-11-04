//! Durable conversation binding before shared native-session startup.

#[cfg(test)]
pub(super) use super::conversation_planning::provision_planning_environment;
pub(super) use super::conversation_planning::recover_planning_environment;
use super::*;
use crate::orchestration::skills::publish_planner_guide;
use crate::store::mcp_capabilities::CapabilityGrant;

/// Create a managed conversation with a caller-owned durable identity.
///
/// A caller that creates the attempt before the native process starts owns this
/// UUID, so the conversation can be bound to it before the Harness Host
/// launches the vendor process.
#[allow(clippy::too_many_arguments)]
pub async fn create_thread_conversation_with_id(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
    title: String,
    conversation_id: String,
    planning_request: Option<String>,
    user_mcp_caller: Option<UserMcpCaller>,
) -> Result<SessionReadyResult, ServiceError> {
    create_thread_conversation_with_capability(
        runtime,
        tasks,
        user_id,
        thread_id,
        harness_id,
        model_id,
        title,
        conversation_id,
        planning_request,
        None,
        user_mcp_caller,
    )
    .await
}

/// The same, for a conversation that gets its own Exec tools capability.
///
/// The capability is issued after the conversation is recorded, because it is
/// tied to that row, and before the agent process starts, because the process
/// is the only thing that ever holds the secret. It reaches the process through
/// the session's environment and nowhere else.
#[allow(clippy::too_many_arguments)]
pub async fn create_thread_conversation_with_capability(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user_id: String,
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
    title: String,
    conversation_id: String,
    planning_request: Option<String>,
    capability: Option<CapabilityGrant>,
    user_mcp_caller: Option<UserMcpCaller>,
) -> Result<SessionReadyResult, ServiceError> {
    validate_harness_selection(&harness_id, model_id.as_deref())?;
    let _admission = runtime.admit_thread_execution(&user_id, &thread_id).await;
    let scope = owned_execution_scope(
        runtime.store.clone(),
        tasks,
        user_id.clone(),
        thread_id.clone(),
    )
    .await?;
    if capability.is_none() && !scope.is_repository_thread {
        let check_store = runtime.store.clone();
        let (check_user, check_thread) = (user_id.clone(), thread_id.clone());
        if run_ledger(move || {
            check_store
                .personal_task_thread(&check_user, &check_thread)
                .map(|thread| thread.is_some())
                .map_err(LedgerError::Database)
        })
        .await?
        {
            return Err(ledger_error(LedgerError::NotOwned));
        }
    }
    if planning_request.is_some() {
        publish_planner_guide(std::path::Path::new(&scope.working_directory)).map_err(|_| {
            ServiceError::new(
                "planning_unavailable",
                "This plan could not be prepared. Please try again.",
                true,
            )
        })?;
    }
    let now = chrono::Utc::now().timestamp();

    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_thread_id = thread_id.clone();
    let binding_harness_id = harness_id.clone();
    let binding_model_id = model_id.clone();
    let binding_conversation_id = conversation_id.clone();
    let binding_title = title.clone();
    let user_mcp_owner =
        user_mcp_caller.as_ref().is_some_and(UserMcpCaller::valid) && capability.is_none();
    run_ledger(move || {
        binding_store.create_conversation_binding(NewConversationBinding {
            id: &binding_conversation_id,
            thread_id: &binding_thread_id,
            user_id: &binding_user_id,
            title: &binding_title,
            title_source: "generated",
            harness_id: &binding_harness_id,
            selected_model_id: binding_model_id.as_deref(),
            adapter_version: None,
            transcript_protocol: "v2",
            now,
        })?;
        if user_mcp_owner {
            mark_user_mcp_owner(&binding_store, &binding_user_id, &binding_conversation_id)?;
        }
        Ok(())
    })
    .await?;

    super::conversation_start::start_bound_conversation(
        runtime,
        scope,
        super::conversation_start::ConversationStart {
            user_id,
            thread_id,
            harness_id,
            model_id,
            title,
            conversation_id,
            planning_request,
            capability,
            user_mcp_caller,
        },
    )
    .await
}

/// Initial admission only; a creation retry never restores a revoked owner marker.
pub(super) fn mark_user_mcp_owner(
    store: &Store,
    user: &str,
    conversation: &str,
) -> Result<(), LedgerError> {
    store
        .lock_connection()
        .map_err(LedgerError::Database)?
        .execute(
            &format!(
                "INSERT INTO user_mcp_conversations(conversation_id,user_id)
          SELECT c.id,c.user_id FROM conversations AS c JOIN threads AS t ON t.id=c.thread_id
          WHERE c.id=?1 AND c.user_id=?2 AND t.loop_id IS NULL AND {}",
                super::user_mcp_admission::PERSON_OWNED
            ),
            [conversation, user],
        )
        .map_err(|error| LedgerError::Database(error.to_string()))?;
    Ok(())
}
